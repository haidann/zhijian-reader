param(
    [Parameter(Mandatory)][string]$AndroidJar,
    [Parameter(Mandatory)][string]$BuildTools,
    [string]$SigningKey,
    [string]$KeyAlias = 'zhijian',
    [string]$Output = 'build/zhijian-0.2.23-bangumi.2.apk'
)
$ErrorActionPreference = 'Stop'
$AndroidJar = (Resolve-Path -LiteralPath $AndroidJar).Path
$BuildTools = (Resolve-Path -LiteralPath $BuildTools).Path
if ($SigningKey) {
    $SigningKey = (Resolve-Path -LiteralPath $SigningKey).Path
    if (!$env:PAPER_KEY_PASSWORD) { throw 'Set PAPER_KEY_PASSWORD to sign an installable APK' }
}
$Output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)

function Run([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE" }
}

Push-Location $PSScriptRoot
try {
    $build = (New-Item -ItemType Directory -Path 'build' -Force).FullName
    $staging = (New-Item -ItemType Directory -Path (Join-Path $build ([guid]::NewGuid().ToString('N'))) -Force).FullName
    $classes = (New-Item -ItemType Directory -Path (Join-Path $staging 'classes')).FullName
    $dex = (New-Item -ItemType Directory -Path (Join-Path $staging 'dex')).FullName
    $resources = Join-Path $staging 'resources.zip'
    $base = Join-Path $staging 'base.apk'
    $aligned = Join-Path $staging 'aligned.apk'

    $sources = Get-ChildItem -LiteralPath 'app/java' -Filter '*.java' -Recurse | Select-Object -ExpandProperty FullName
    Run 'javac' (@('--release','8','-encoding','UTF-8','-classpath',$AndroidJar,'-d',$classes) + $sources)
    $bytecode = Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | Select-Object -ExpandProperty FullName
    Run 'java' (@('-cp',(Join-Path $BuildTools 'lib/d8.jar'),'com.android.tools.r8.D8','--release',
        '--min-api','26','--lib',$AndroidJar,'--output',$dex) + $bytecode)
    Run (Join-Path $BuildTools 'aapt2.exe') @('compile','--dir','app/res','-o',$resources)
    Run (Join-Path $BuildTools 'aapt2.exe') @('link','--manifest','app/AndroidManifest.xml','-I',$AndroidJar,
        '-o',$base,$resources)
    $assetRoot = (Resolve-Path -LiteralPath 'app/assets').Path
    $archive = [IO.Compression.ZipFile]::Open($base, [IO.Compression.ZipArchiveMode]::Update)
    try {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $archive, (Join-Path $dex 'classes.dex'), 'classes.dex',
            [IO.Compression.CompressionLevel]::NoCompression) | Out-Null
        # AAPT2 -A on Windows can record backslashes in asset names, which AssetManager cannot resolve.
        foreach ($asset in Get-ChildItem -LiteralPath $assetRoot -File -Recurse) {
            $relative = [IO.Path]::GetRelativePath($assetRoot, $asset.FullName).Replace('\','/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $asset.FullName, "assets/$relative",
                [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally {
        $archive.Dispose()
    }
    Run (Join-Path $BuildTools 'zipalign.exe') @('-f','-P','16','4',$base,$aligned)
    $alignedZip = [IO.Compression.ZipFile]::OpenRead($aligned)
    try {
        if (!$alignedZip.GetEntry('assets/ui/index.html') -or
            ($alignedZip.Entries | Where-Object { $_.FullName.Contains('\') })) {
            throw 'APK entries must use forward slashes and include assets/ui/index.html'
        }
    } finally {
        $alignedZip.Dispose()
    }

    New-Item -ItemType Directory -Path (Split-Path -Parent $Output) -Force | Out-Null
    if ($SigningKey) {
        $signer = Join-Path $BuildTools 'lib/apksigner.jar'
        Run 'java' @('-jar',$signer,'sign','--ks',$SigningKey,'--ks-key-alias',$KeyAlias,'--ks-pass',
            'env:PAPER_KEY_PASSWORD','--v4-signing-enabled','false','--out',$Output,$aligned)
        Run 'java' @('-jar',$signer,'verify','--verbose','--print-certs',$Output)
    } else {
        Copy-Item -LiteralPath $aligned -Destination $Output -Force
        Write-Output 'Unsigned output. Use -SigningKey to build an installable APK.'
    }
    Run (Join-Path $BuildTools 'zipalign.exe') @('-c','-P','16','4',$Output)
    Write-Output $Output
} finally {
    Pop-Location
}
