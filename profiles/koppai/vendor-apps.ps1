Write-Host "Installing Herdr..."
Invoke-RestMethod -UseBasicParsing "https://releases.herdr.dev/app/install.ps1" | Invoke-Expression
