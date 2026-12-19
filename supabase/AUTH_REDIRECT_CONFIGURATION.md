# E-Dollar Group authentication redirects

Production application: `https://edollar-group.netlify.app`.
Existing Supabase project: `ukhjxqcwjdzvqkhkvrni`.

The existing callback is `/auth/confirm`, a browser page in `src/app/auth/confirm/page.tsx`. Keeping it in the browser preserves support for Supabase default email links, whose session is in a fragment that a server route cannot read. The page also handles direct token hashes and PKCE codes. Do not add a competing `/auth/callback` route.

## Netlify configuration

In the site's environment variables, use the **Production** context and make the values available to **Builds** and **Functions**:

| Variable | Production value |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://edollar-group.netlify.app` |
| `APP_URL` | `https://edollar-group.netlify.app` |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://ukhjxqcwjdzvqkhkvrni.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Existing publishable key for this project |
| `SUPABASE_SERVICE_ROLE_KEY` | Existing service-role key, server only |

Keep the existing keys. Never prefix the service-role key with `NEXT_PUBLIC_` or expose it to the browser. `.env.production.example` contains placeholders, not credentials.

Deploy the updated code after saving the variables. Public Next.js variables are embedded at build time; changing the dashboard value alone does not update an existing deployment. `APP_URL` is the server-side override; `NEXT_PUBLIC_APP_URL` is the fallback. Keep both equal. No authentication redirect origin is derived from incoming request headers or an unchecked `next` parameter.

For local development, keep `.env.local` private with `NEXT_PUBLIC_APP_URL=http://localhost:3000` and, if set, `APP_URL=http://localhost:3000`. A local file must not become Netlify's production environment. Local development values do not justify adding localhost or broad preview wildcards to this production project's allowlist. Authentication against this production project retains its production Site URL.

## Supabase dashboard

Open [URL Configuration for the existing project](https://supabase.com/dashboard/project/ukhjxqcwjdzvqkhkvrni/auth/url-configuration).

1. Set **Site URL** to `https://edollar-group.netlify.app`.
2. Add the exact **Redirect URL** `https://edollar-group.netlify.app/auth/confirm`.
3. Remove obsolete localhost, loopback, and unused broad wildcard redirect entries from the production configuration. Preserve any independently verified integration URLs that are still required.
4. Save. Do not change public sign-up settings, providers, users, roles, RLS, company assignments, or database schemas for this fix.

Only `/auth/confirm` is used as an external email redirect. `/set-password` and `/dashboard` are internal navigations after verification and do not need additional allowlist entries. If an invitation or recovery `redirectTo` is absent from the allowlist, Supabase can silently use the Site URL instead; both settings must be correct.

## Email templates

Inspect **Authentication → Email Templates**, including any custom email-sending hook/provider templates already in use. Replace only stale link destinations; preserve branding, content, and template metadata. Nothing should contain a hardcoded localhost origin.

Recommended direct token-hash links use the configured Site URL and the existing callback:

**Invite user**

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=invite">Accept invitation</a>
```

**Reset password**

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=recovery">Reset password</a>
```

**Confirm signup** and **Magic link**, if used by existing integrations

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email">Confirm email</a>
```

**Change email address**, if used

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email_change">Confirm email change</a>
```

Supporting these callbacks does not enable public sign-up or add new sign-in providers. Default `{{ .ConfirmationURL }}` templates also remain supported. Direct token-hash templates avoid requiring password recovery to be completed in the same browser as the original request; default PKCE recovery links require the original verifier cookie.

## Flow and verification

1. A company admin invites a new cashier or confirmer. The existing role checks, profile company/role, invitation options, and activity metadata remain intact. The email redirect is the configured production callback.
2. The callback verifies the link with Supabase, verifies the user with `getUser()`, and persists the existing SSR session cookies. It removes URL credentials before constructing the browser client, so automatic session detection cannot consume the one-time code a second time.
3. Invitation/recovery users reach `/set-password`. The server keeps its verified-claims check, password confirmation, and 12-character minimum. Saving only updates the password and then redirects to `/dashboard`, where the existing company, active-user, and role checks apply.
4. Other valid email confirmations lead to `/dashboard`. Missing, expired, unsupported, or rejected links lead to the login error page. Arbitrary external `next`/`redirect_to` destinations are ignored.

Run `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`. Authentication tests execute the real server actions with isolated dependencies, exercise the installed Supabase SDK over mocked HTTP, verify session cookies across browser/server clients, test default PKCE recovery, and reject production loopback URLs. They do not send emails or change hosted users.

After deployment, use a dedicated newly invited test account. In a private browser, open its invitation, confirm the production domain and password page, set its password yourself, and check the role-appropriate dashboard. Then request recovery at `https://edollar-group.netlify.app/forgot-password`, open the email in that same browser when using default PKCE templates, and confirm the production password page again. Never share passwords or one-time email links in logs or chat. An auth-only test account without a company profile can test verification/password setup but is correctly denied a staff dashboard.

Existing emails are not rewritten when settings change. Discard old invitation/reset emails with stale destinations and use newly issued links. Do not modify existing users solely to perform these checks.

References: [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates), [Netlify environment contexts and scopes](https://docs.netlify.com/build/environment-variables/overview/).
