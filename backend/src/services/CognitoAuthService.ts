import crypto from 'node:crypto';
import {
  AdminConfirmSignUpCommand,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
  ForgotPasswordCommand,
  InitiateAuthCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

export interface AuthService {
  isGoogleEnabled(): boolean;
  getGoogleAuthUrl(redirectUri: string, state?: string): string;
  exchangeGoogleCode(
    code: string,
    redirectUri: string
  ): Promise<{ token: string; email: string; name: string; sub: string }>;
  register(opts: {
    userId: string;
    email: string;
    password: string;
    name: string;
  }): Promise<string>;
  login(email: string, password: string): Promise<string>;
  forgotPassword(email: string): Promise<{ destinationHint: string }>;
  confirmForgotPassword(email: string, code: string, newPassword: string): Promise<void>;
  ensureDemoUser(opts: {
    userId: string;
    email: string;
    password: string;
    name: string;
  }): Promise<string>;
  verifyToken(token: string): Promise<{ bathsafeUserId: string; sub: string; email?: string } | null>;
}

export interface CognitoConfig {
  userPoolId: string;
  clientId: string;
  cognitoDomain?: string;
  googleClientId?: string;
  googleClientSecret?: string;
}

/**
 * Amazon Cognito User Pool Authentication + Universal Google OAuth2 (all Google accounts via
 * Cognito Hosted UI OR direct Google OAuth2 with prompt=select_account) + Email Forgot-Password OTP.
 */
export class CognitoAuthService implements AuthService {
  private readonly client: CognitoIdentityProviderClient;
  private readonly userPoolId: string;
  private readonly clientId: string;
  private readonly cognitoDomain: string;
  private readonly googleClientId: string;
  private readonly googleClientSecret: string;
  private readonly verifier: ReturnType<typeof CognitoJwtVerifier.create>;
  private readonly verifyCache = new Map<
    string,
    { result: { bathsafeUserId: string; sub: string; email?: string }; expiresAt: number }
  >();

  constructor(config: CognitoConfig, client?: CognitoIdentityProviderClient) {
    this.userPoolId = config.userPoolId;
    this.clientId = config.clientId;
    this.cognitoDomain = (config.cognitoDomain ?? process.env.COGNITO_DOMAIN ?? '').replace(/\/+$/, '');
    this.googleClientId = config.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '';
    this.googleClientSecret = config.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '';
    this.client = client ?? new CognitoIdentityProviderClient({});
    this.verifier = CognitoJwtVerifier.create({
      userPoolId: config.userPoolId,
      tokenUse: 'id',
      clientId: config.clientId,
    });
  }

  isGoogleEnabled(): boolean {
    return Boolean(this.cognitoDomain || (this.googleClientId && this.googleClientSecret));
  }

  getGoogleAuthUrl(redirectUri: string, state = 'bathsafe'): string {
    if (this.cognitoDomain) {
      const params = new URLSearchParams({
        identity_provider: 'Google',
        redirect_uri: redirectUri,
        response_type: 'code',
        client_id: this.clientId,
        scope: 'openid email profile',
        prompt: 'select_account',
        state,
      });
      return `${this.cognitoDomain}/oauth2/authorize?${params.toString()}`;
    }
    if (this.googleClientId) {
      const params = new URLSearchParams({
        client_id: this.googleClientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        access_type: 'offline',
        prompt: 'select_account',
        state,
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }
    throw new Error('Neither COGNITO_DOMAIN nor GOOGLE_CLIENT_ID is configured for Google OAuth');
  }

  async exchangeGoogleCode(
    code: string,
    redirectUri: string
  ): Promise<{ token: string; email: string; name: string; sub: string }> {
    if (this.cognitoDomain) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: this.clientId,
        code,
        redirect_uri: redirectUri,
      });
      const res = await fetch(`${this.cognitoDomain}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res.ok) throw new Error('Cognito OAuth2 token exchange failed');
      const json = (await res.json()) as { id_token?: string };
      if (!json.id_token) throw new Error('Cognito OAuth2 response missing id_token');
      const payload = await this.verifier.verify(json.id_token);
      const email = String(payload.email ?? '').toLowerCase();
      const name = String(payload.name ?? email.split('@')[0] ?? 'BathSafe User');
      return { token: json.id_token, email, name, sub: payload.sub };
    }

    if (this.googleClientId && this.googleClientSecret) {
      const body = new URLSearchParams({
        code,
        client_id: this.googleClientId,
        client_secret: this.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      });
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!tokenRes.ok) throw new Error('Google OAuth token exchange failed');
      const tokenJson = (await tokenRes.json()) as { id_token?: string };
      if (!tokenJson.id_token) throw new Error('Google OAuth response missing id_token');

      const infoRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokenJson.id_token)}`
      );
      if (!infoRes.ok) throw new Error('Failed to verify Google ID token');
      const info = (await infoRes.json()) as {
        aud?: string;
        email?: string;
        name?: string;
        sub?: string;
        email_verified?: string;
      };
      if (info.aud !== this.googleClientId || !info.email || info.email_verified !== 'true') {
        throw new Error('Google ID token verification failed');
      }
      return {
        token: tokenJson.id_token,
        email: info.email.toLowerCase(),
        name: info.name ?? info.email.split('@')[0],
        sub: info.sub ?? info.email,
      };
    }

    throw new Error('Google OAuth is not configured');
  }

  async register(opts: {
    userId: string;
    email: string;
    password: string;
    name: string;
  }): Promise<string> {
    const signUpRes = await this.client.send(
      new SignUpCommand({
        ClientId: this.clientId,
        Username: opts.email,
        Password: opts.password,
        UserAttributes: [
          { Name: 'email', Value: opts.email },
          { Name: 'name', Value: opts.name },
          { Name: 'custom:bathsafeUserId', Value: opts.userId },
        ],
      })
    );

    await this.client.send(
      new AdminConfirmSignUpCommand({
        UserPoolId: this.userPoolId,
        Username: opts.email,
      })
    );

    const loginRes = await this.login(opts.email, opts.password);
    return loginRes || signUpRes.UserSub!;
  }

  async login(email: string, password: string): Promise<string> {
    const res = await this.client.send(
      new InitiateAuthCommand({
        AuthFlow: 'USER_PASSWORD_AUTH',
        ClientId: this.clientId,
        AuthParameters: {
          USERNAME: email,
          PASSWORD: password,
        },
      })
    );
    const idToken = res.AuthenticationResult?.IdToken;
    if (!idToken) {
      throw new Error('Cognito authentication did not return an IdToken');
    }
    return idToken;
  }

  async forgotPassword(email: string): Promise<{ destinationHint: string }> {
    const res = await this.client.send(
      new ForgotPasswordCommand({
        ClientId: this.clientId,
        Username: email.toLowerCase(),
      })
    );
    return {
      destinationHint: res.CodeDeliveryDetails?.Destination ?? email,
    };
  }

  async confirmForgotPassword(email: string, code: string, newPassword: string): Promise<void> {
    await this.client.send(
      new ConfirmForgotPasswordCommand({
        ClientId: this.clientId,
        Username: email.toLowerCase(),
        ConfirmationCode: code,
        Password: newPassword,
      })
    );
  }

  async ensureDemoUser(opts: {
    userId: string;
    email: string;
    password: string;
    name: string;
  }): Promise<string> {
    try {
      return await this.login(opts.email, opts.password);
    } catch {
      await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: opts.email,
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: opts.email },
            { Name: 'email_verified', Value: 'true' },
            { Name: 'name', Value: opts.name },
            { Name: 'custom:bathsafeUserId', Value: opts.userId },
          ],
        })
      );
      await this.client.send(
        new AdminSetUserPasswordCommand({
          UserPoolId: this.userPoolId,
          Username: opts.email,
          Password: opts.password,
          Permanent: true,
        })
      );
      return await this.login(opts.email, opts.password);
    }
  }

  async verifyToken(token: string): Promise<{ bathsafeUserId: string; sub: string; email?: string } | null> {
    const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
    const cached = this.verifyCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    const remember = (result: { bathsafeUserId: string; sub: string; email?: string }, expSec?: number) => {
      if (this.verifyCache.size >= 512) {
        const firstKey = this.verifyCache.keys().next().value;
        if (firstKey) this.verifyCache.delete(firstKey);
      }
      const maxTtl = Date.now() + 5 * 60 * 1000;
      const jwtExp = expSec ? expSec * 1000 - 5000 : maxTtl;
      this.verifyCache.set(cacheKey, { result, expiresAt: Math.min(maxTtl, jwtExp) });
      return result;
    };

    try {
      const payload = await this.verifier.verify(token);
      const customId = payload['custom:bathsafeUserId'];
      return remember(
        {
          sub: payload.sub,
          bathsafeUserId: typeof customId === 'string' && customId ? customId : payload.sub,
          email: typeof payload.email === 'string' ? payload.email : undefined,
        },
        typeof payload.exp === 'number' ? payload.exp : undefined
      );
    } catch {
      if (this.googleClientId) {
        try {
          const infoRes = await fetch(
            `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`
          );
          if (infoRes.ok) {
            const info = (await infoRes.json()) as {
              aud?: string;
              sub?: string;
              email?: string;
              exp?: string;
            };
            if (info.aud === this.googleClientId && info.sub) {
              return remember(
                { sub: info.sub, bathsafeUserId: info.sub, email: info.email },
                info.exp ? Number(info.exp) : undefined
              );
            }
          }
        } catch {
          return null;
        }
      }
      return null;
    }
  }
}
