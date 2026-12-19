# Google OAuth (All Accounts) & Real Email Setup

## 1. Allow ANY Google Account Worldwide to Sign In
To allow **all Google users** (`@gmail.com` and Google Workspace accounts—not just test users) to sign in to BathSafe:
1. Open [Google Cloud Console → APIs & Services → OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent).
2. Choose **User Type: External**.
3. Fill in App Name (`BathSafe`), Support Email, and Developer Email.
4. Click **Publish App** so Publishing Status is **In Production** (this lifts the 100-test-user restriction so anyone with a Google account can sign in).
5. Go to **Credentials → Create Credentials → OAuth client ID → Web application**:
   - **Authorized JavaScript origins**: `http://localhost:4000` and your CloudFront URL `https://<distribution>.cloudfront.net`
   - **Authorized redirect URIs**:
     - `http://localhost:4000/auth/callback`
     - `https://<cognito-domain>.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse` (for Cognito Federated OAuth)
6. Copy `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` into `.env` (for local) or `infra/terraform/terraform.tfvars` (for AWS).

## 2. Real Email Sending for Forgot Password & Alerts
- **In AWS Deployment**: Amazon Cognito + Amazon SES automatically sends 6-digit password reset emails (`ForgotPasswordCommand`) and SNS sends per-contact alert emails.
- **In Local Preview**: Copy `.env.example` to `.env` and set `SMTP_USER` + a Gmail App Password in `SMTP_PASS` to send real emails to any inbox.
