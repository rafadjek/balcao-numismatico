$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$projectRoot = $PSScriptRoot
$envPath = Join-Path $projectRoot '.env'
$secureTemplate = $null
$securePassword = $null
$templatePointer = [IntPtr]::Zero
$password = $null
$passwordPointer = [IntPtr]::Zero

try {
  Write-Host 'Vou configurar a conexão deste projeto com o Supabase.'
  Write-Host 'No Supabase, abra Connect > Session pooler e copie a URI. Cole a URI com [YOUR-DATABASE-PASSWORD] ainda no lugar da senha.'
  Write-Host 'A URL e a senha não aparecerão na tela.'
  $secureTemplate = Read-Host 'URI do Session pooler' -AsSecureString
  if ($secureTemplate.Length -eq 0) { throw 'A URI não pode ficar vazia.' }
  $templatePointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureTemplate)
  $connectionTemplate = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($templatePointer).Trim()
  if ($connectionTemplate -notmatch '^postgres(ql)?://') { throw 'A URI copiada precisa começar com postgresql:// ou postgres://.' }
  if (-not $connectionTemplate.Contains('[YOUR-DATABASE-PASSWORD]')) {
    throw 'Na URI copiada, mantenha [YOUR-DATABASE-PASSWORD] no lugar da senha e tente novamente.'
  }

  Write-Host ''
  Write-Host 'Agora digite a senha nova do banco. Ela não aparecerá na tela.'
  $securePassword = Read-Host 'Senha do banco' -AsSecureString
  if ($securePassword.Length -eq 0) { throw 'A senha não pode ficar vazia.' }

  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  $encodedPassword = [Uri]::EscapeDataString($password)
  $databaseUrl = $connectionTemplate.Replace('[YOUR-DATABASE-PASSWORD]', $encodedPassword)

  Write-Host ''
  Write-Host 'Baixe o certificado em Supabase > Database > Settings > SSL Configuration > Download certificate.'
  $certificateCandidates = @(
    (Join-Path $projectRoot 'prod-ca-2021.crt'),
    (Join-Path (Join-Path $env:USERPROFILE 'Downloads') 'prod-ca-2021.crt'),
    (Join-Path (Join-Path $env:USERPROFILE 'Desktop') 'prod-ca-2021.crt')
  )
  $certificateSource = $certificateCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (-not $certificateSource) {
    $certificateSource = Read-Host 'Caminho completo do certificado .crt baixado'
    $certificateSource = $certificateSource.Trim().Trim('"')
  }
  if (-not (Test-Path -LiteralPath $certificateSource -PathType Leaf)) {
    throw 'Não encontrei o arquivo do certificado. Baixe o certificado SSL do Supabase e informe o caminho completo.'
  }
  $certificateDestination = Join-Path $projectRoot 'supabase-ca.crt'
  Copy-Item -LiteralPath $certificateSource -Destination $certificateDestination -Force

  $lines = @()
  if (Test-Path -LiteralPath $envPath) {
    $lines = @(Get-Content -LiteralPath $envPath | Where-Object {
      $_ -notmatch '^\s*DATABASE_URL\s*=' -and $_ -notmatch '^\s*SUPABASE_CA_CERT_PATH\s*='
    })
  }
  $lines += "DATABASE_URL=$databaseUrl"
  $lines += "SUPABASE_CA_CERT_PATH=$certificateDestination"
  [IO.File]::WriteAllLines($envPath, $lines, [Text.UTF8Encoding]::new($false))
  $databaseUrl = $null
  $connectionTemplate = $null
  $encodedPassword = $null
  $password = $null

  Set-Location $projectRoot
  Write-Host ''
  Write-Host 'Conexão salva no .env local. Agora vou criar as tabelas no Supabase.'
  & npm run db:migrate
  if ($LASTEXITCODE -ne 0) {
    throw 'A migração não terminou. Confira a mensagem acima; a conexão ficou salva no .env local.'
  }

  Write-Host ''
  Write-Host 'Pronto! As tabelas foram criadas. A senha ficou somente no .env local, que não é enviado ao Git.'
} catch {
  Write-Host ''
  Write-Host "Não consegui concluir: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if ($templatePointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($templatePointer)
  }
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  $password = $null
  $secureTemplate = $null
  $securePassword = $null
}
