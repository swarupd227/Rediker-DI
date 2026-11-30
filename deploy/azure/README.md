# Deploy Rediker DI to Azure (demo)

Everything goes into the **Microsoft Azure Sponsorship** subscription. There are two ways to run it:

- **From the laptop, with the Azure CLI signed in (`az login`).** `deploy/azure/deploy.ps1` uses only the core CLI and `az rest`. This matters on networks where the `containerapp` extension can't be installed, as on the development laptop. Names and secrets are kept in `deploy/out/rediker.env` (gitignored), using the same keys as step 1 below plus `SUB=Microsoft Azure Sponsorship`.
  1. Create the resource group, registry and MySQL server with the `az group`, `az acr` and `az mysql` commands from steps 2–3.
  2. Build both images with `az acr build` from the extracted bundle.
  3. Run `pwsh deploy/azure/deploy.ps1 -Step env`, then `-Step seed`, then `-Step app`. `-Step status` shows what is deployed.
  4. To update the running app after new commits: `pwsh deploy/azure/deploy.ps1 -Step release`. Then check it with `npx tsx src/evals/remote.ts --base=<app URL>` in `packages/server`, with the access code in `RDI_ACCESS_CODE`.
- **From Azure Cloud Shell (Bash)**, with the blocks below. Every block starts from a fresh Cloud Shell: it sets the subscription and reads the names saved in step 1 from `~/rediker.env`. If that file is gone (Cloud Shell without storage loses it), see [Recovering `~/rediker.env`](#recovering-redikerenv).

What gets created, all in **East US 2**, in one resource group:

| Resource | Purpose | Approximate cost |
|---|---|---|
| Azure Container Registry (Basic) | Holds the Rediker DI image, built in Azure | ~$5 / month |
| Azure Database for MySQL Flexible Server (Burstable B1ms, 32 GB) | The warehouse (`rdi_warehouse`) and the app's own data (`rdi_app`: AI key, conversations, audit) | ~$15–20 / month |
| Container Apps environment + Log Analytics | Runs the app and the one-off seed job; keeps console logs | Pay per use |
| Container App `rediker-di-app` (1 vCPU, 2 GiB, 1 replica) | The server and the web app, on one HTTPS URL | ~$40–60 / month while running |
| Container Apps job `rediker-di-seed` | Loads the Rediker snapshot into MySQL, run once per new snapshot | Seconds of compute |

**About the data.** Azure can't reach the Rediker server over the VPN, so the data travels as the **snapshot** (`.snapshot/`, the read-only extract). It holds student names, and it goes to exactly three places:
- the bundle you upload to Cloud Shell
- a temporary seed image in the private registry, deleted after seeding
- the MySQL server

It never goes to GitHub, and the app image doesn't contain it. Passwords, contact details, medical, IEP and fee fields were never extracted.

The demo is protected by a shared **access code**, not by sign-in. Personas switch per browser.

---

## Step 0 · On the laptop: make the bundle

On the development laptop, in `C:\Users\swarupd\demo\Rediker-DI`, with the latest work committed:

```powershell
npm run deploy:bundle
```

It writes `deploy\out\rediker-di-<commit>.tgz`, which holds the committed source plus the snapshot. In Cloud Shell, use **Manage files › Upload** to upload that file to your home directory.

## Step 1 · Names, passwords and the code (once)

```bash
az account set --subscription "Microsoft Azure Sponsorship"
az extension add --name containerapp --upgrade --only-show-errors
for p in Microsoft.App Microsoft.OperationalInsights Microsoft.ContainerRegistry Microsoft.DBforMySQL; do az provider register --namespace $p --only-show-errors; done

SUFFIX=$(openssl rand -hex 3)
cat > ~/rediker.env <<EOF
RG=rg-rediker-di-demo
LOCATION=eastus2
ACR=acrrediker$SUFFIX
MYSQL=mysql-rediker-$SUFFIX
ENVIRONMENT=cae-rediker-di
APP=rediker-di-app
JOB=rediker-di-seed
DB_ADMIN_USER=rdiadmin
DB_ADMIN_PASSWORD=$(openssl rand -hex 16)
DB_READER_PASSWORD=$(openssl rand -hex 16)
DB_APP_PASSWORD=$(openssl rand -hex 16)
SECRET_KEY=$(openssl rand -hex 32)
ACCESS_CODE=$(openssl rand -hex 4)
TAG=
EOF
chmod 600 ~/rediker.env
source ~/rediker.env
echo "Demo access code: $ACCESS_CODE"
```

Note the access code: you and your audience type it once per browser. `SECRET_KEY` encrypts the AI key saved in AI Settings. Keep `~/rediker.env`, because a new `SECRET_KEY` makes a saved AI key unreadable, and it would then have to be entered again.

## Step 2 · Resource group, registry and images

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env

az group create --name $RG --location $LOCATION --output none
az acr create --name $ACR --resource-group $RG --location $LOCATION --sku Basic --admin-enabled true --output none

BUNDLE=$(ls -t ~/rediker-di-*.tgz | head -1); echo "Using $BUNDLE"
rm -rf ~/rediker-di && mkdir ~/rediker-di && tar -xzf $BUNDLE -C ~/rediker-di
cd ~/rediker-di
TAG=$(basename $BUNDLE .tgz | sed 's/^rediker-di-//')
sed -i "s/^TAG=.*/TAG=$TAG/" ~/rediker.env
echo "Building rediker-di:$TAG and the seed image in Azure (about 5 minutes each)"
az acr build --registry $ACR --image rediker-di:$TAG --image rediker-di:latest --no-logs --output none .
az acr build --registry $ACR --image rediker-di-seed:$TAG --build-arg INCLUDE_SNAPSHOT=1 --no-logs --output none .
az acr repository show-tags --name $ACR --repository rediker-di -o tsv
```

The last line should list `$TAG` and `latest`. The registry's admin login lets the app and the job pull images without a role assignment, which this subscription's account isn't allowed to create.

## Step 3 · MySQL Flexible Server and the Container Apps environment

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env

az mysql flexible-server create \
  --resource-group $RG --name $MYSQL --location $LOCATION \
  --admin-user $DB_ADMIN_USER --admin-password "$DB_ADMIN_PASSWORD" \
  --sku-name Standard_B1ms --tier Burstable --storage-size 32 --version 8.0.21 \
  --public-access 0.0.0.0 --high-availability Disabled --yes --output none
az containerapp env create --name $ENVIRONMENT --resource-group $RG --location $LOCATION --output none
echo "MySQL and the environment are ready"
```

About 5–10 minutes. `--public-access 0.0.0.0` lets only Azure services (the app and the job) connect, and TLS is required.

## Step 4 · Load the snapshot (seed job)

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
DB_HOST=$MYSQL.mysql.database.azure.com
ACR_SERVER=$(az acr show --name $ACR --query loginServer -o tsv)
ACR_PASSWORD=$(az acr credential show --name $ACR --query "passwords[0].value" -o tsv)

az containerapp job create --name $JOB --resource-group $RG --environment $ENVIRONMENT \
  --trigger-type Manual --replica-timeout 1800 --replica-retry-limit 0 --parallelism 1 --replica-completion-count 1 \
  --image $ACR_SERVER/rediker-di-seed:$TAG --registry-server $ACR_SERVER --registry-username $ACR --registry-password "$ACR_PASSWORD" \
  --cpu 1 --memory 2Gi \
  --secrets "root-url=mysql://$DB_ADMIN_USER:$DB_ADMIN_PASSWORD@$DB_HOST:3306" "reader-password=$DB_READER_PASSWORD" "app-password=$DB_APP_PASSWORD" \
  --env-vars DI_DB_ROOT_URL=secretref:root-url DI_DB_READER_PASSWORD=secretref:reader-password DI_DB_APP_PASSWORD=secretref:app-password DI_DB_SSL=1 \
  --command npx tsx packages/warehouse/src/load.ts --output none

az containerapp job start --name $JOB --resource-group $RG --output none
echo "Loading the snapshot: about 5 minutes."
until s=$(az containerapp job execution list --name $JOB --resource-group $RG --query "[0].properties.status" -o tsv); [[ "$s" =~ ^(Succeeded|Failed|Stopped|Degraded)$ ]]; do sleep 15; echo "  ${s:-starting}"; done
echo "Seed finished: $s"
```

It should end with `Succeeded`. If it says `Failed`, show the job's log:

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
az monitor log-analytics query -w $(az containerapp env show -n $ENVIRONMENT -g $RG --query properties.appLogsConfiguration.logAnalyticsConfiguration.customerId -o tsv) --analytics-query "ContainerAppConsoleLogs_CL | where ContainerJobName_s == '$JOB' | project Log_s | take 60" -o tsv
```

When it has succeeded, remove the seed image (it holds the snapshot) and the uploaded bundle:

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
az acr repository delete --name $ACR --repository rediker-di-seed --yes --output none
rm -f ~/rediker-di-*.tgz && rm -rf ~/rediker-di/.snapshot
echo "Seed image and bundle removed"
```

## Step 5 · Run the app

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
DB_HOST=$MYSQL.mysql.database.azure.com
ACR_SERVER=$(az acr show --name $ACR --query loginServer -o tsv)
ACR_PASSWORD=$(az acr credential show --name $ACR --query "passwords[0].value" -o tsv)

az containerapp create --name $APP --resource-group $RG --environment $ENVIRONMENT \
  --image $ACR_SERVER/rediker-di:$TAG --registry-server $ACR_SERVER --registry-username $ACR --registry-password "$ACR_PASSWORD" \
  --target-port 8788 --ingress external --transport auto \
  --min-replicas 1 --max-replicas 1 --cpu 1 --memory 2Gi \
  --secrets "reader-password=$DB_READER_PASSWORD" "app-password=$DB_APP_PASSWORD" "secret-key=$SECRET_KEY" "access-code=$ACCESS_CODE" \
  --env-vars DI_DB_HOST_URL=mysql://$DB_HOST:3306 DI_DB_SSL=1 DI_DB_READER_PASSWORD=secretref:reader-password DI_DB_APP_PASSWORD=secretref:app-password DI_SECRET_KEY=secretref:secret-key DI_DEMO_ACCESS_CODE=secretref:access-code \
  --output none

URL=https://$(az containerapp show --name $APP --resource-group $RG --query properties.configuration.ingress.fqdn -o tsv)
echo "Rediker DI: $URL   (access code: $ACCESS_CODE)"
```

Open the URL and enter the access code. Then set up the AI key in the app itself:
1. From the user menu, switch to **Kavya Iyer · DI Administrator**, or stay as Head of School.
2. Open **AI Settings** in the sidebar.
3. Paste the Anthropic key, choose **Test this key**, then **Save and use it**.

The key is tested before it's saved, stored encrypted in MySQL, and never shown again. Until a key is saved, questions are answered by the offline planner.

Check the server's start-up line:

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
az containerapp logs show --name $APP --resource-group $RG --tail 20
```

It should include `access code on`, plus either `live Claude (key from settings)` or `offline planner`.

---

## Updating after new commits

1. On the laptop, run `npm run deploy:bundle` and upload the new `.tgz` to Cloud Shell.
2. Run this block. It rebuilds the app image only, and the data is untouched:

```bash
az account set --subscription "Microsoft Azure Sponsorship"
(
  set -e
  source ~/rediker.env
  BUNDLE=$(ls -t ~/rediker-di-*.tgz | head -1); [ -n "$BUNDLE" ] || { echo "Upload a bundle first"; exit 1; }
  rm -rf ~/rediker-di && mkdir ~/rediker-di && tar -xzf $BUNDLE -C ~/rediker-di && cd ~/rediker-di
  TAG=$(basename $BUNDLE .tgz | sed 's/^rediker-di-//')
  echo "Building rediker-di:$TAG"
  az acr build --registry $ACR --image rediker-di:$TAG --image rediker-di:latest --no-logs --output none .
  ACR_SERVER=$(az acr show --name $ACR --query loginServer -o tsv)
  az containerapp update --name $APP --resource-group $RG --image $ACR_SERVER/rediker-di:$TAG --output none
  sed -i "s/^TAG=.*/TAG=$TAG/" ~/rediker.env
  rm -f ~/rediker-di-*.tgz && rm -rf ~/rediker-di/.snapshot
  echo "Deployed $TAG"
)
```

For a **new snapshot** (after re-running `npm run db:extract` on the laptop), build the seed image as in step 2 and run step 4 again. You don't need to recreate the job, only point it at the new image: `az containerapp job update --name $JOB --resource-group $RG --image $(az acr show --name $ACR --query loginServer -o tsv)/rediker-di-seed:$TAG`, then `az containerapp job start ...`. A reload rebuilds the warehouse only. The AI key, conversations and audit in `rdi_app` are kept.

## Recovering `~/rediker.env`

```bash
az account set --subscription "Microsoft Azure Sponsorship"
RG=rg-rediker-di-demo; APP=rediker-di-app
cat > ~/rediker.env <<EOF
RG=$RG
LOCATION=eastus2
APP=$APP
JOB=rediker-di-seed
ENVIRONMENT=cae-rediker-di
ACR=$(az acr list --resource-group $RG --query "[0].name" -o tsv)
MYSQL=$(az mysql flexible-server list --resource-group $RG --query "[0].name" -o tsv)
ACCESS_CODE=$(az containerapp secret show --name $APP --resource-group $RG --secret-name access-code --query value -o tsv)
SECRET_KEY=$(az containerapp secret show --name $APP --resource-group $RG --secret-name secret-key --query value -o tsv)
DB_READER_PASSWORD=$(az containerapp secret show --name $APP --resource-group $RG --secret-name reader-password --query value -o tsv)
DB_APP_PASSWORD=$(az containerapp secret show --name $APP --resource-group $RG --secret-name app-password --query value -o tsv)
TAG=$(az containerapp show --name $APP --resource-group $RG --query "properties.template.containers[0].image" -o tsv | sed 's/.*://')
EOF
chmod 600 ~/rediker.env
echo "Recovered. The MySQL admin password is not recoverable this way; reset it with az mysql flexible-server update --admin-password if a new seed is needed."
```

## Between demos, and removing everything

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
# Pause (the first visit afterwards takes about a minute): 
az containerapp update -n $APP -g $RG --min-replicas 0 --output none
az mysql flexible-server stop -g $RG -n $MYSQL
# Resume:  az mysql flexible-server start -g $RG -n $MYSQL && az containerapp update -n $APP -g $RG --min-replicas 1 --output none
```

```bash
az account set --subscription "Microsoft Azure Sponsorship"
source ~/rediker.env
az group delete --name $RG --yes --no-wait
rm -f ~/rediker.env
```

## Demo limits

- **No sign-in.** The access code keeps strangers out but does not identify anyone. Personas switch per browser. Rediker login or Entra ID sign-in is the production step.
- **Secrets are Container App secrets, and images are pulled with the registry's admin login.** Key Vault and a managed identity with `AcrPull` are the production step; both need an account that can assign roles.
- **One replica.** Conversations are saved in MySQL, so a restart keeps them, but a run that is in progress when the app restarts ends with "cut off when Rediker DI restarted".
