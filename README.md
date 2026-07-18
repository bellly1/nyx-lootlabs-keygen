# Nyx — LootLabs → EasyAuth 1-day key (anti-bypass)

You **do not need to buy a domain**. LootLabs only needs a **public HTTPS URL** — free Cloudflare Tunnel works.

```
User opens YOUR loot-link only
        ↓
Completes LootLabs offers
        ↓
LootLabs hits POSTBACK → server stores one-time ticket (ip + unique_id)
        ↓
User lands on DESTINATION page (new tab) → key shows instantly
        ↓
Bypass that skips offers → no postback → no key
```

## What “Destination URL” means

In the LootLabs locker, **Destination URL** = the page that opens **after** someone finishes the locker.  
That is **this site** (the page that shows the key).

You put that URL in LootLabs. You **never** share it publicly.  
You only share the **loot-link** (e.g. `https://loot-link.com/s?...`).

---

## Setup (once)

### 1. EasyAuth bot token

1. EasyAuth dashboard → app `app_mjlPU10F`
2. Create bot token → copy `ea_...` (once)

### 2. Env file

```powershell
cd C:\Users\bell\Pictures\RobloxInt\lootlabs-keygen
copy .env.example .env
notepad .env
```

Set:

```env
EASYAUTH_BOT_TOKEN=ea_your_token_here
EASYAUTH_APP_ID=app_mjlPU10F
KEY_DURATION_SECONDS=86400
CLAIM_SECRET=pick-a-long-random-string
REQUIRE_POSTBACK=true
```

### 3. Install & start server on your PC

```powershell
npm install
npm start
```

Leave this window open.

### 4. Free public URL (no domain) — Cloudflare Tunnel

Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation/) once, then in a **second** terminal:

```powershell
cloudflared tunnel --url http://localhost:3000
```

It prints something like:

```text
https://random-words-here.trycloudflare.com
```

That URL **is** your Destination URL base. Put it in `.env` as `PUBLIC_URL` (optional, for logs), then use it in LootLabs (below).

**Note:** Free quick tunnels change URL when you restart cloudflared. For a stable free URL later, use Railway/Render free tier or a named Cloudflare tunnel.

---

## LootLabs panel (exact fields)

### A. Content locker — Destination URL

```text
https://YOUR-TUNNEL.trycloudflare.com/?s=YOUR_CLAIM_SECRET
```

Example:

```text
https://lucky-cat-abc.trycloudflare.com/?s=mySharedSecret
```

What happens: after locker, browser opens this tab → key appears (if postback already fired).

### B. Advanced tab — Postback (anti-bypass)

Enable postback and set:

```text
https://YOUR-TUNNEL.trycloudflare.com/api/lootlabs/postback
```

If you set `POSTBACK_SECRET` in `.env`:

```text
https://YOUR-TUNNEL.trycloudflare.com/api/lootlabs/postback?secret=YOUR_POSTBACK_SECRET
```

LootLabs will call this with `click_id`, `ip`, `unique_id` when a task is completed.

### C. What users get

Give them **only** the LootLabs short link:

```text
https://loot-link.com/s?xxxxxx
```

Optional stronger binding (per-session):

```text
https://loot-link.com/s?xxxxxx&puid=SOME_RANDOM_ID
```

`puid` comes back as `click_id` on postback; the claim page can match it if you also put `?puid=` on the destination (advanced). **IP matching is enough** for most setups.

### D. Optional: Redirect API (extra anti-bypass)

In Advanced → encrypt destination, append `&data=...` to the loot-link so the final unlock URL is encrypted. See LootLabs “Redirect API (Anti-Bypass)” docs.

---

## How anti-bypass works

| Situation | Result |
|-----------|--------|
| User finishes real locker | Postback → ticket → page shows 1-day key |
| Someone opens destination URL directly | No ticket → **no key** |
| Bypass skips offers | No postback → **no key** |
| Bypass still triggers LootLabs completion | LootLabs still gets conversion; **one** ticket → **one** key then burned |
| Same postback / unique_id twice | Second claim fails (ticket used) |

So you do **not** “give free keys to bypassers.” Without LootLabs completion postback, nothing is issued.

---

## Test locally

With `REQUIRE_POSTBACK=true` and `ALLOW_DEV_FAKE=true` in `.env`:

```text
http://localhost:3000/api/dev/fake-postback?s=YOUR_CLAIM_SECRET
```

Then open:

```text
http://localhost:3000/?s=YOUR_CLAIM_SECRET
```

Admin key (skips postback, secret required):

```text
http://localhost:3000/api/test-generate?s=YOUR_CLAIM_SECRET
```

---

## Secrets map

| Secret | Where |
|--------|--------|
| `ea_...` bot token | Server `.env` only — never in C++ / Discord public |
| `CLAIM_SECRET` | Destination URL query + `.env` |
| `POSTBACK_SECRET` | Postback URL query + `.env` (optional) |
| EasyAuth app secret / public key | C++ loader only (RedeemKey) |

Never put `EASYAUTH_BOT_TOKEN` in the loader or frontend JS.

---

## Deploy options (if you want 24/7 without PC)

| Option | Domain needed? | Notes |
|--------|----------------|--------|
| Cloudflare Tunnel on your PC | No | Free; PC must stay on |
| Railway / Render free | No | Auto HTTPS URL |
| VPS + nginx | Optional | More control |

---

## API (EasyAuth)

```http
POST https://api.easyauth.site/api/v1/discord/app_mjlPU10F/generatekey
Authorization: Bearer ea_...
```

Body: `duration_seconds: 86400`, `max_activations: 1`, `hwid_lock: true`, etc.
