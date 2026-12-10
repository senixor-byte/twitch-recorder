$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot

function Get-VerifiedArchive($url, $sha256, $destination) {
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $destination
    if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $sha256) {
        throw "Unexpected SHA256 for $url"
    }
}

$ffmpegArchive = (New-TemporaryFile).FullName
$streamlinkArchive = (New-TemporaryFile).FullName
try {
    Get-VerifiedArchive 'https://github.com/GyanD/codexffmpeg/releases/download/7.1/ffmpeg-7.1-essentials_build.zip' `
        'FA7D4D7E795DB0E2503F49F105F46ED5852386F0CFDD819899BE3B65EBDE24FC' $ffmpegArchive
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($ffmpegArchive)
    try {
        $notices = New-Item -ItemType Directory -Force -Path (Join-Path $root 'ffmpeg-notices')
        $prefix = 'ffmpeg-7.1-essentials_build/'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($prefix + 'bin/ffmpeg.exe'), (Join-Path $root 'ffmpeg.exe'), $true)
        foreach ($name in 'LICENSE', 'README.txt') {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($prefix + $name), (Join-Path $notices.FullName $name), $true)
        }
    } finally { $zip.Dispose() }

    $runtime = New-Item -ItemType Directory -Force -Path (Join-Path $root 'streamlink/runtime')
    Get-VerifiedArchive 'https://github.com/streamlink/windows-builds/releases/download/8.6.3-1/streamlink-8.6.3-1-py315-x86_64.zip' `
        '3B1F1470D4B135080A8107CA2917379CA3FF5ACADBCDC215568B79EEA1450497' $streamlinkArchive
    tar.exe -xf $streamlinkArchive --strip-components 1 -C $runtime.FullName
    if ($LASTEXITCODE -ne 0) { throw 'Streamlink extraction failed' }
} finally {
    Remove-Item -LiteralPath $ffmpegArchive, $streamlinkArchive -Force
}
