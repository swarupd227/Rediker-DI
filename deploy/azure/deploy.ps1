# Deploys Rediker DI to Azure from the development laptop with the core Azure CLI only (az + az rest),
# for networks where the containerapp CLI extension can't be installed. Same resources as README.md.
# Names and secrets come from deploy/out/rediker.env (gitignored; see README step 1 for its keys).
#
#   pwsh deploy/azure/deploy.ps1 -Step env     # Log Analytics + Container Apps environment
#   pwsh deploy/azure/deploy.ps1 -Step seed    # create/update and run the seed job (loads the snapshot)
#   pwsh deploy/azure/deploy.ps1 -Step app     # create/update the app, print its URL
#   pwsh deploy/azure/deploy.ps1 -Step status  # what is deployed
#
# Request bodies carry secrets, so they are written to a temp file, sent, and deleted at once.
#   pwsh deploy/azure/deploy.ps1 -Step logs -Name rediker-di-seed   # console log of the job or app (lags a few minutes)
#   pwsh deploy/azure/deploy.ps1 -Step release # Azure builds the pushed commit from GitHub and the app is updated (the usual update)
param([Parameter(Mandatory)][ValidateSet('env', 'seed', 'migrate', 'app', 'release', 'status', 'logs')][string]$Step, [string]$Name)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$E = @{}
Get-Content (Join-Path $root 'deploy\out\rediker.env') | Where-Object { $_ -match '=' } | ForEach-Object { $k, $v = $_ -split '=', 2; $E[$k] = $v }
$sub = $E.SUB
$subId = az account show --subscription $sub --query id -o tsv
$base = "https://management.azure.com/subscriptions/$subId/resourceGroups/$($E.RG)/providers"
$api = 'api-version=2024-03-01'
$dbHost = "$($E.MYSQL).mysql.database.azure.com"

function Invoke-Arm([string]$method, [string]$url, $body) {
  $args = @('rest', '--method', $method, '--url', $url, '--subscription', $sub)
  $tmp = $null
  if ($null -ne $body) {
    $tmp = New-TemporaryFile
    $body | ConvertTo-Json -Depth 20 | Set-Content $tmp -Encoding utf8NoBOM
    $args += @('--body', "@$tmp", '--headers', 'Content-Type=application/json')
  }
  try {
    $out = az @args
    if ($LASTEXITCODE -ne 0) { throw "az rest $method $url failed" }
    if ($out) { return ($out | Out-String | ConvertFrom-Json) }
  } finally { if ($tmp) { Remove-Item $tmp -Force } }
}

function Wait-Provisioned([string]$url, [string]$what) {
  for ($i = 0; $i -lt 120; $i++) {
    $state = (Invoke-Arm GET "$url`?$api").properties.provisioningState
    if ($state -in 'Succeeded', 'Failed', 'Canceled') { Write-Host "$what`: $state"; if ($state -ne 'Succeeded') { throw "$what $state" }; return }
    Start-Sleep 10
  }
  throw "$what did not finish provisioning"
}

$envUrl = "$base/Microsoft.App/managedEnvironments/$($E.ENVIRONMENT)"
$acrServer = "$($E.ACR).azurecr.io"
function Get-AcrPassword { az acr credential show --name $E.ACR --subscription $sub --query 'passwords[0].value' -o tsv }

switch ($Step) {
  'env' {
    $law = "law-rediker-di"
    az monitor log-analytics workspace create --resource-group $E.RG --workspace-name $law --location $E.LOCATION --subscription $sub --only-show-errors --output none
    $customerId = az monitor log-analytics workspace show --resource-group $E.RG --workspace-name $law --subscription $sub --query customerId -o tsv
    $sharedKey = az monitor log-analytics workspace get-shared-keys --resource-group $E.RG --workspace-name $law --subscription $sub --query primarySharedKey -o tsv
    Invoke-Arm PUT "$envUrl`?$api" @{ location = $E.LOCATION; properties = @{ appLogsConfiguration = @{ destination = 'log-analytics'; logAnalyticsConfiguration = @{ customerId = $customerId; sharedKey = $sharedKey } } } } | Out-Null
    Wait-Provisioned $envUrl 'Container Apps environment'
  }
  'seed' {
    $jobUrl = "$base/Microsoft.App/jobs/$($E.JOB)"
    $body = @{
      location   = $E.LOCATION
      properties = @{
        environmentId = "/subscriptions/$subId/resourceGroups/$($E.RG)/providers/Microsoft.App/managedEnvironments/$($E.ENVIRONMENT)"
        configuration = @{
          triggerType          = 'Manual'
          replicaTimeout       = 1800
          replicaRetryLimit    = 0
          manualTriggerConfig  = @{ parallelism = 1; replicaCompletionCount = 1 }
          secrets              = @(
            @{ name = 'acr-password'; value = (Get-AcrPassword) },
            @{ name = 'root-url'; value = "mysql://$($E.DB_ADMIN_USER):$($E.DB_ADMIN_PASSWORD)@$dbHost`:3306" },
            @{ name = 'reader-password'; value = $E.DB_READER_PASSWORD },
            @{ name = 'app-password'; value = $E.DB_APP_PASSWORD }
          )
          registries           = @(@{ server = $acrServer; username = $E.ACR; passwordSecretRef = 'acr-password' })
        }
        template      = @{
          containers = @(@{
              name      = 'seed'
              image     = "$acrServer/rediker-di-seed:$($E.TAG)"
              command   = @('npx', 'tsx', 'packages/warehouse/src/load.ts')
              env       = @(
                @{ name = 'DI_DB_ROOT_URL'; secretRef = 'root-url' },
                @{ name = 'DI_DB_READER_PASSWORD'; secretRef = 'reader-password' },
                @{ name = 'DI_DB_APP_PASSWORD'; secretRef = 'app-password' },
                @{ name = 'DI_DB_SSL'; value = '1' }
              )
              resources = @{ cpu = 1; memory = '2Gi' }
            })
        }
      }
    }
    Invoke-Arm PUT "$jobUrl`?$api" $body | Out-Null
    Wait-Provisioned $jobUrl 'Seed job'
    $run = Invoke-Arm POST "$jobUrl/start?$api" @{}
    $exec = $run.name
    Write-Host "Seed execution $exec started; loading takes about 5 minutes."
    for ($i = 0; $i -lt 120; $i++) {
      Start-Sleep 15
      $s = (Invoke-Arm GET "$jobUrl/executions/$exec`?$api").properties.status
      Write-Host "  $s"
      if ($s -in 'Succeeded', 'Failed', 'Stopped', 'Degraded') { break }
    }
    if ($s -ne 'Succeeded') { throw "Seed ended $s; see the job's console log in Log Analytics (ContainerAppConsoleLogs_CL)." }
    Write-Host 'Seed succeeded.'
    # The app reads which build it is serving when it starts, so a running one is restarted onto the new data.
    # On a first deploy there is no app yet.
    $appUrl = "$base/Microsoft.App/containerApps/$($E.APP)"
    $revision = az rest --method GET --url "$appUrl`?$api" --subscription $sub --query properties.latestReadyRevisionName -o tsv 2>$null
    if ($revision) {
      Invoke-Arm POST "$appUrl/revisions/$revision/restart`?$api" @{} | Out-Null
      Write-Host "App restarted onto the new data ($revision)."
    }
  }
  'migrate' {
    $jobUrl = "$base/Microsoft.App/jobs/$($E.JOB)"
    $body = @{
      location   = $E.LOCATION
      properties = @{
        environmentId = "/subscriptions/$subId/resourceGroups/$($E.RG)/providers/Microsoft.App/managedEnvironments/$($E.ENVIRONMENT)"
        configuration = @{
          triggerType         = 'Manual'
          replicaTimeout      = 600
          replicaRetryLimit   = 0
          manualTriggerConfig = @{ parallelism = 1; replicaCompletionCount = 1 }
          secrets             = @(
            @{ name = 'acr-password'; value = (Get-AcrPassword) },
            @{ name = 'root-url'; value = "mysql://$($E.DB_ADMIN_USER):$($E.DB_ADMIN_PASSWORD)@$dbHost`:3306" },
            @{ name = 'app-password'; value = $E.DB_APP_PASSWORD }
          )
          registries          = @(@{ server = $acrServer; username = $E.ACR; passwordSecretRef = 'acr-password' })
        }
        template      = @{
          containers = @(@{
              name      = 'seed'
              image     = "$acrServer/rediker-di:$($E.TAG)"
              command   = @('npx', 'tsx', 'packages/warehouse/src/load.ts', '--app-only')
              env       = @(
                @{ name = 'DI_DB_ROOT_URL'; secretRef = 'root-url' },
                @{ name = 'DI_DB_APP_PASSWORD'; secretRef = 'app-password' },
                @{ name = 'DI_DB_SSL'; value = '1' }
              )
              resources = @{ cpu = 0.5; memory = '1Gi' }
            })
        }
      }
    }
    Invoke-Arm PUT "$jobUrl`?$api" $body | Out-Null
    Wait-Provisioned $jobUrl 'Migration job'
    $exec = (Invoke-Arm POST "$jobUrl/start?$api" @{}).name
    foreach ($i in 1..60) {
      Start-Sleep 10
      $s = (Invoke-Arm GET "$jobUrl/executions/$exec`?$api").properties.status
      if ($s -in 'Succeeded', 'Failed', 'Stopped', 'Degraded') { break }
    }
    Write-Host "app schema update: $s"
    if ($s -ne 'Succeeded') { throw "The app schema update ended $s" }
  }
  'app' {
    $appUrl = "$base/Microsoft.App/containerApps/$($E.APP)"
    # Voice: SPEECH names an Azure AI Speech resource in the same resource group. Its key is read at
    # deploy time and kept only as a secret of the app.
    $speechSecrets = @(); $speechEnv = @()
    if ($E.SPEECH) {
      $speechKey = az cognitiveservices account keys list --name $E.SPEECH --resource-group $E.RG --subscription $sub --query key1 -o tsv
      if (-not $speechKey) { throw "Could not read the key of the speech resource $($E.SPEECH)" }
      $speechSecrets = @(@{ name = 'speech-key'; value = $speechKey })
      $speechEnv = @(@{ name = 'DI_AZURE_SPEECH_KEY'; secretRef = 'speech-key' }, @{ name = 'DI_AZURE_SPEECH_REGION'; value = $E.LOCATION })
    }
    $body = @{
      location   = $E.LOCATION
      properties = @{
        managedEnvironmentId = "/subscriptions/$subId/resourceGroups/$($E.RG)/providers/Microsoft.App/managedEnvironments/$($E.ENVIRONMENT)"
        configuration        = @{
          ingress    = @{ external = $true; targetPort = 8788; transport = 'auto' }
          secrets    = @(
            @{ name = 'acr-password'; value = (Get-AcrPassword) },
            @{ name = 'reader-password'; value = $E.DB_READER_PASSWORD },
            @{ name = 'app-password'; value = $E.DB_APP_PASSWORD },
            @{ name = 'secret-key'; value = $E.SECRET_KEY },
            @{ name = 'access-code'; value = $E.ACCESS_CODE }
          ) + $speechSecrets
          registries = @(@{ server = $acrServer; username = $E.ACR; passwordSecretRef = 'acr-password' })
        }
        template             = @{
          containers = @(@{
              name      = 'app'
              image     = "$acrServer/rediker-di:$($E.TAG)"
              env       = @(
                @{ name = 'DI_DB_HOST_URL'; value = "mysql://$dbHost`:3306" },
                @{ name = 'DI_DB_SSL'; value = '1' },
                @{ name = 'DI_DB_READER_PASSWORD'; secretRef = 'reader-password' },
                @{ name = 'DI_DB_APP_PASSWORD'; secretRef = 'app-password' },
                @{ name = 'DI_SECRET_KEY'; secretRef = 'secret-key' },
                @{ name = 'DI_DEMO_ACCESS_CODE'; secretRef = 'access-code' }
              ) + $speechEnv
              resources = @{ cpu = 1; memory = '2Gi' }
              probes    = @(@{ type = 'Startup'; httpGet = @{ path = '/healthz'; port = 8788 }; initialDelaySeconds = 3; periodSeconds = 5; failureThreshold = 36 })
            })
          scale      = @{ minReplicas = 1; maxReplicas = 1 }
        }
      }
    }
    Invoke-Arm PUT "$appUrl`?$api" $body | Out-Null
    Wait-Provisioned $appUrl 'App'
    $fqdn = (Invoke-Arm GET "$appUrl`?$api").properties.configuration.ingress.fqdn
    Write-Host "Rediker DI: https://$fqdn"
  }
  'release' {
    # Azure builds the pushed commit straight from GitHub: nothing is packed or uploaded from this machine,
    # so the app build can't pick up the snapshot or uncommitted edits. No data is touched.
    Push-Location $root
    try {
      if (git status --porcelain --untracked-files=no) { throw 'Commit or set aside the changes first: a release builds a pushed commit.' }
      $sha = git rev-parse HEAD
      $tag = git rev-parse --short HEAD
      $repo = git remote get-url origin
      $remote = (git ls-remote origin refs/heads/main) -split '\s+' | Select-Object -First 1
      if ($remote -ne $sha) { throw "Push first (git push, from Git Bash): origin/main is not $tag." }
    } finally { Pop-Location }
    $envFile = Join-Path $root 'deploy\out\rediker.env'
    (Get-Content $envFile) -replace '^TAG=.*', "TAG=$tag" | Set-Content $envFile
    $env:PYTHONIOENCODING = 'utf-8'
    $ErrorActionPreference = 'Continue'
    foreach ($i in 1..3) {
      $status = (az acr build --registry $E.ACR --subscription $sub --image "rediker-di:$tag" --image rediker-di:latest --no-logs --query status -o tsv "$repo#$sha" 2>&1 | Select-String -Pattern '^Succeeded$|^Failed$' | Out-String).Trim()
      Write-Host "build attempt $i`: $status"
      if ($status -eq 'Succeeded') { break }
    }
    if ($status -ne 'Succeeded') { throw 'The image build failed.' }
    # New app tables are created before the app that uses them starts: the job runs the new app image
    # with --app-only, which touches the app schema and never the warehouse or the snapshot.
    pwsh -NoProfile -File $PSCommandPath -Step migrate
    if ($LASTEXITCODE -ne 0) { throw 'The app schema update failed; the running app is unchanged.' }
    foreach ($i in 1..3) {
      pwsh -NoProfile -File $PSCommandPath -Step app
      if ($LASTEXITCODE -eq 0) {
        Write-Host "released $tag; waiting for the new revision to take over"
        $appUrl = "$base/Microsoft.App/containerApps/$($E.APP)"
        $ready = $false
        foreach ($n in 1..60) {
          $p = (Invoke-Arm GET "$appUrl`?$api").properties
          if ($p.latestReadyRevisionName -eq $p.latestRevisionName) { $ready = $true; break }
          Start-Sleep 10
        }
        if (-not $ready) { throw "released $tag, but the new revision never became ready" }
        # The old revision keeps answering for a while after the new one is ready.
        Start-Sleep 60
        Write-Host 'checking every page'
        $url = 'https://' + (az rest --method get --url "$base/Microsoft.App/containerApps/$($E.APP)?$api" --subscription $sub --query properties.configuration.ingress.fqdn -o tsv)
        $env:RDI_ACCESS_CODE = $E.ACCESS_CODE
        Set-Location (Join-Path $root 'packages\server')
        npx tsx src/evals/walkthrough.ts --base=$url
        if ($LASTEXITCODE -ne 0) { throw "released $tag, but the page check found problems" }
        exit 0
      }
      Write-Host "update attempt $i failed"
    }
    throw 'The app update failed.'
  }
  'logs' {
    $target = if ($Name) { $Name } else { $E.APP }
    $ws = az monitor log-analytics workspace show --resource-group $E.RG --workspace-name law-rediker-di --subscription $sub --query customerId -o tsv
    $tmp = New-TemporaryFile
    @{ query = "union ContainerAppConsoleLogs_CL, ContainerAppSystemLogs_CL | where ContainerJobName_s == '$target' or ContainerAppName_s == '$target' or JobName_s == '$target' | where TimeGenerated > ago(2h) | project TimeGenerated, Log_s, Reason_s | order by TimeGenerated asc" } | ConvertTo-Json | Set-Content $tmp -Encoding utf8NoBOM
    try {
      $r = az rest --method post --url "https://api.loganalytics.io/v1/workspaces/$ws/query" --resource https://api.loganalytics.io --body "@$tmp" --headers Content-Type=application/json | Out-String | ConvertFrom-Json
    } finally { Remove-Item $tmp -Force }
    foreach ($row in $r.tables[0].rows) { Write-Host ('{0}  {1} {2}' -f ([string]$row[0]).Substring(11, 8), $row[2], $row[1]) }
  }
  'status' {
    foreach ($kind in 'managedEnvironments', 'jobs', 'containerApps') {
      $list = Invoke-Arm GET "$base/Microsoft.App/$kind`?$api"
      foreach ($r in $list.value) { Write-Host ("{0,-20} {1,-22} {2}" -f $kind, $r.name, $r.properties.provisioningState) }
    }
  }
}
