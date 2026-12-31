Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Windows.Forms,System.Drawing
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'settings.json'
$config = @{ Url=''; Key=''; DriveFolder='' }
if (Test-Path $configPath) {
    $saved = Get-Content -Raw $configPath | ConvertFrom-Json
    foreach ($k in @('Url','Key','DriveFolder')) { $config[$k] = [string]$saved.$k }
}
function Save-SidebarSettings {
    @{ Url=$config.Url; DriveFolder=$config.DriveFolder } | ConvertTo-Json | Set-Content -Encoding UTF8 $configPath
}
function Capture-ChartScreen {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width,$bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($bounds.Left,$bounds.Top,0,0,$bitmap.Size) }
    finally { $graphics.Dispose() }
    return $bitmap
}
$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="Qwen Chart Sidebar" Width="380" Height="760" Topmost="True"
 WindowStartupLocation="Manual" Background="#211C12" Foreground="#F1E2C7">
 <Window.Resources>
  <Style TargetType="Button"><Setter Property="Margin" Value="0,4,0,4"/><Setter Property="Padding" Value="9,7"/></Style>
  <Style TargetType="TextBox"><Setter Property="Margin" Value="0,3,0,7"/><Setter Property="Padding" Value="5"/></Style>
  <Style TargetType="TextBlock"><Setter Property="TextWrapping" Value="Wrap"/></Style>
 </Window.Resources>
 <DockPanel Margin="14">
  <StackPanel DockPanel.Dock="Top">
   <TextBlock Text="Qwen chart analyst" FontSize="22" FontWeight="Bold" Foreground="#E7BD85"/>
   <TextBlock Text="MNQ · Journal assistant" Margin="0,2,0,10"/>
   <Expander Header="Connection settings" Foreground="#E7BD85" Margin="0,0,0,8">
    <StackPanel Margin="0,8,0,0">
     <TextBlock Text="Colab tunnel URL"/><TextBox Name="UrlBox"/>
     <TextBlock Text="Colab session key"/><PasswordBox Name="KeyBox" Margin="0,3,0,7" Padding="5"/>
     <TextBlock Text="Local Google Drive folder (QwenCharts)"/>
     <DockPanel><Button Name="BrowseDrive" DockPanel.Dock="Right" Content="Browse" Margin="5,3,0,7"/><TextBox Name="DriveBox"/></DockPanel>
     <Button Name="SaveSettings" Content="Save settings"/>
    </StackPanel>
   </Expander>
   <TextBlock Text="Journal context" FontWeight="Bold"/>
   <TextBlock Name="PacketLabel" Text="No journal packet loaded" FontSize="12"/>
   <UniformGrid Columns="2">
    <Button Name="LoadPacket" Content="Load JSON file"/>
    <Button Name="PastePacket" Content="Use clipboard"/>
   </UniformGrid>
   <TextBlock Text="Chart instruction" FontWeight="Bold" Margin="0,6,0,0"/>
   <TextBox Name="Instruction" Height="65" AcceptsReturn="True" TextWrapping="Wrap" Text="Use AI BRIEF. Review the supplied chart using the journal rules. Return a JSON journal update."/>
   <UniformGrid Columns="3">
    <Button Name="Capture" Content="Capture screen"/>
    <Button Name="PickImage" Content="Choose image"/>
    <Button Name="ClipboardImage" Content="Paste image"/>
   </UniformGrid>
   <DockPanel><Button Name="PreviewImage" DockPanel.Dock="Right" Content="Preview"/><TextBlock Name="ImageLabel" Text="No screenshot selected" FontSize="12" Margin="0,3,0,5"/></DockPanel>
   <Button Name="Analyze" Content="Analyze chart" Background="#E7BD85" Foreground="#211C12" FontWeight="Bold"/>
   <TextBlock Name="Status" Text="Ready" Margin="0,4,0,8" Foreground="#E7BD85"/>
   <TextBlock Text="JSON response" FontWeight="Bold"/>
   <UniformGrid Columns="2">
    <Button Name="CopyResult" Content="Copy JSON"/>
    <Button Name="SaveResult" Content="Save JSON"/>
   </UniformGrid>
  </StackPanel>
  <TextBox Name="Result" IsReadOnly="True" AcceptsReturn="True" TextWrapping="Wrap"
    VerticalScrollBarVisibility="Auto" Background="#302819" Foreground="#F1E2C7"
    FontFamily="Consolas" FontSize="12"/>
 </DockPanel>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Parse($xaml)
foreach ($name in @('UrlBox','KeyBox','DriveBox','BrowseDrive','SaveSettings','PacketLabel','LoadPacket','PastePacket','Instruction','Capture','PickImage','ClipboardImage','PreviewImage','ImageLabel','Analyze','Status','CopyResult','SaveResult','Result')) {
    Set-Variable -Name $name -Value $window.FindName($name)
}
$UrlBox.Text=$config.Url; $KeyBox.Password=$config.Key; $DriveBox.Text=$config.DriveFolder
$script:packet = @{}
$script:imagePath = ''
$area = [System.Windows.SystemParameters]::WorkArea
$window.Height = [Math]::Min(760,$area.Height)
$window.Left = $area.Right - $window.Width
$window.Top = $area.Top
$BrowseDrive.Add_Click({
    $dialog=New-Object System.Windows.Forms.FolderBrowserDialog
    if ($dialog.ShowDialog() -eq 'OK') { $DriveBox.Text=$dialog.SelectedPath }
})
$SaveSettings.Add_Click({
    $config.Url=$UrlBox.Text.Trim().TrimEnd('/'); $config.Key=$KeyBox.Password
    $config.DriveFolder=$DriveBox.Text.Trim()
    Save-SidebarSettings
    $Status.Text='Settings saved locally.'
})
function Set-JournalPacket([string]$json) {
    $obj = $json | ConvertFrom-Json
    if ($obj -is [array] -or $null -eq $obj -or $obj -is [string]) { throw 'Expected a JSON object.' }
    $script:packet=$obj
    $PacketLabel.Text='Journal context loaded'
}
$LoadPacket.Add_Click({
    try {
        $d=New-Object Microsoft.Win32.OpenFileDialog
        $d.Filter='JSON files|*.json|All files|*.*'
        if ($d.ShowDialog()) { Set-JournalPacket (Get-Content -Raw -LiteralPath $d.FileName) }
    } catch { $Status.Text=$_.Exception.Message }
})
$PastePacket.Add_Click({
    try { Set-JournalPacket ([System.Windows.Clipboard]::GetText()) }
    catch { $Status.Text=$_.Exception.Message }
})
function Save-ChartImage($bitmap) {
    if (-not (Test-Path -LiteralPath $DriveBox.Text -PathType Container)) { throw 'Choose an existing local Drive folder first.' }
    $folder=Join-Path $DriveBox.Text 'screenshots'
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $path=Join-Path $folder (([guid]::NewGuid().ToString())+'.png')
    $bitmap.Save($path,[System.Drawing.Imaging.ImageFormat]::Png)
    $script:imagePath=$path
    $ImageLabel.Text='Selected · '+[IO.Path]::GetFileName($path)
}
$Capture.Add_Click({
    try {
        $window.Hide()
        Start-Sleep -Milliseconds 400
        $bmp=Capture-ChartScreen
        try { Save-ChartImage $bmp } finally { $bmp.Dispose() }
        $Status.Text='Full desktop captured. Review the screenshot before sending.'
    } catch { $Status.Text=$_.Exception.Message }
    finally { $window.Show(); $window.Activate() }
})
$PickImage.Add_Click({
    try {
        $d=New-Object Microsoft.Win32.OpenFileDialog
        $d.Filter='Images|*.png;*.jpg;*.jpeg;*.webp;*.bmp'
        if ($d.ShowDialog()) {
            $bmp=[System.Drawing.Bitmap]::FromFile($d.FileName)
            try { Save-ChartImage $bmp } finally { $bmp.Dispose() }
            $Status.Text='Image copied to Drive folder.'
        }
    } catch { $Status.Text=$_.Exception.Message }
})
$ClipboardImage.Add_Click({
    try {
        if (-not [System.Windows.Forms.Clipboard]::ContainsImage()) { throw 'Copy a chart screenshot to the clipboard first.' }
        $bmp=[System.Windows.Forms.Clipboard]::GetImage()
        try { Save-ChartImage $bmp } finally { $bmp.Dispose() }
        $Status.Text='Clipboard image copied to Drive folder.'
    } catch { $Status.Text=$_.Exception.Message }
})
$PreviewImage.Add_Click({
    try {
        if (-not $script:imagePath) { throw 'Select an image first.' }
        Start-Process -FilePath $script:imagePath
    } catch { $Status.Text=$_.Exception.Message }
})
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(400)
$timer.Add_Tick({
    if ($script:pending -and $script:pending.IsCompleted) {
        $timer.Stop()
        try {
            $answer=$script:worker.EndInvoke($script:pending)
            if ($script:worker.HadErrors) { throw $script:worker.Streams.Error[0].ToString() }
            $Result.Text=[string]::Join([Environment]::NewLine,[string[]]$answer)
            $null=$Result.Text | ConvertFrom-Json
            $Status.Text='Analysis ready. Copy or save JSON for journal import.'
            try {
                # Auto-apply bridge (bridge\journal_bridge.py): queue for the open
                # journal at 127.0.0.1:8771, which applies it itself. Best-effort:
                # if the bridge is not running, Copy/Save JSON below still works.
                $null=Invoke-RestMethod -Uri 'http://127.0.0.1:8773/queue' -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($Result.Text)) -TimeoutSec 5
                $Status.Text='Analysis ready. Queued for journal auto-apply (127.0.0.1:8771).'
            } catch {
                $Status.Text='Analysis ready. Bridge not running; use Copy JSON or Save JSON.'
            }
        } catch { $Status.Text='Analysis failed: '+$_.Exception.Message }
        finally { $script:worker.Dispose(); $script:pending=$null; $Analyze.IsEnabled=$true }
    }
})
$Analyze.Add_Click({
    try {
        $url=$UrlBox.Text.Trim().TrimEnd('/')
        if (-not $url -or -not $KeyBox.Password) { throw 'Enter the Colab URL and session key in settings.' }
        if (-not $script:imagePath) { throw 'Capture or choose a chart image first.' }
        $brief=Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'journal-brief.txt')
        $body=@{ image_name=[IO.Path]::GetFileName($script:imagePath); instruction=$Instruction.Text; journal=$script:packet; brief=$brief } | ConvertTo-Json -Depth 100
        $Status.Text='Analyzing. Drive sync and model loading may take time…'
        $script:worker=[PowerShell]::Create()
        $jobCode={
            param($endpoint,$key,$json)
            $ErrorActionPreference='Stop'
            $headers=@{ 'X-Session-Key'=$key }
            $job=Invoke-RestMethod -Uri ($endpoint+'/jobs') -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 60
            $deadline=[DateTime]::UtcNow.AddMinutes(20)
            do {
                Start-Sleep -Seconds 3
                $state=Invoke-RestMethod -Uri ($endpoint+'/jobs/'+$job.job_id) -Headers $headers -TimeoutSec 60
                if ($state.status -eq 'error') { throw $state.error }
                if ($state.status -eq 'done') { $state.result | ConvertTo-Json -Depth 100; return }
            } while ([DateTime]::UtcNow -lt $deadline)
            throw 'Analysis timed out. Check the Colab session and Drive sync.'
        }
        $null=$script:worker.AddScript($jobCode).AddArgument($url).AddArgument($KeyBox.Password).AddArgument($body)
        $script:pending=$script:worker.BeginInvoke()
        $Analyze.IsEnabled=$false
        $timer.Start()
    } catch { $Status.Text='Analysis failed: '+$_.Exception.Message }
})
$CopyResult.Add_Click({
    if ($Result.Text) { [System.Windows.Clipboard]::SetText($Result.Text); $Status.Text='JSON copied.' }
})
$SaveResult.Add_Click({
    try {
        if (-not $Result.Text) { throw 'No response to save.' }
        $d=New-Object Microsoft.Win32.SaveFileDialog
        $d.Filter='JSON files|*.json'; $d.FileName='qwen-journal-update.json'
        if ($d.ShowDialog()) { [IO.File]::WriteAllText($d.FileName,$Result.Text,(New-Object Text.UTF8Encoding $false)); $Status.Text='JSON saved.' }
    } catch { $Status.Text=$_.Exception.Message }
})
$window.Add_Closed({ $timer.Stop(); if ($script:worker) { $script:worker.Dispose() } })
$null=$window.ShowDialog()
