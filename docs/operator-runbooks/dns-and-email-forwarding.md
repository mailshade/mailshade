<!-- markdownlint-disable MD013 MD034 -->
# DNS A-records + email forwarding — production mailshade.org

Operator-facing runbook for the production domain. The required output is (a)
live A-records pointing the apex + `www` + `auth` of `mailshade.org` at the
production VPS, and (b) operational `mailshade.org` forwarding addresses.
Defensive `.com` / `.app` purchases and redirects are separate operator/counsel
decisions, not launch gates, and must not be pointed at this VPS unless that is
the recorded domain strategy.

## Preconditions

- `mailshade.org` is already purchased and visible in the domain dashboard.
- The production VPS IP `159.198.66.186` is reachable and the operator confirms via `ping -c 3 159.198.66.186` from the laptop.
- A personal inbox to receive forwarded mail (per `.dev-profile/developer.md` this is the operator's primary Gmail; the runbook uses `<operator-personal-inbox>@gmail.com` as the placeholder).
- `dig` is installed locally (`brew install bind` on macOS if `which dig` returns nothing).
- The configured DNS account controls `mailshade.org`.
- 10 minutes plus DNS propagation.

## Steps

1. Open the domain dashboard and select `mailshade.org`.
2. Click **Manage** → top tab **Advanced DNS**. If a "BasicDNS" or "ParkingDNS" nameserver is set on the **Domain** tab, switch to **Namecheap BasicDNS** first (Domain tab → Nameservers → Namecheap BasicDNS → save → wait ~10 minutes for the change to propagate before mutating Advanced DNS records, otherwise records vanish).
3. Delete any **PARKING** placeholder records that Namecheap auto-creates (CNAME `@` → `parkingpage.namecheap.com`, URL Redirect `www` → `mailshade.com/parking`, etc.). Mark the row → click the trash icon → confirm.
4. Add **three A-records**, each TTL `Automatic` (Namecheap default 30 min):
   - Host `@`, Value `159.198.66.186`, Type `A Record`.
   - Host `www`, Value `159.198.66.186`, Type `A Record`.
   - Host `auth`, Value `159.198.66.186`, Type `A Record`.
   Click the green checkmark on each row to save.
5. Top tab **Domain** → scroll to **Redirect Email** (do **NOT** confuse with the "Email" tab which sells Private Email). Click **Add Forwarder**. Add five rows, all pointing at `<operator-personal-inbox>@gmail.com`:
   - `hello` → `<operator-personal-inbox>@gmail.com`
   - `support` → `<operator-personal-inbox>@gmail.com`
   - `privacy` → `<operator-personal-inbox>@gmail.com`
   - `security` → `<operator-personal-inbox>@gmail.com`
   - `dmca` → `<operator-personal-inbox>@gmail.com`
   Save. Namecheap will inject MX records pointing at `mx1-hosting.jellyfish.systems` / `mx2-hosting.jellyfish.systems` automatically — do **not** add them by hand.
6. (Optional but recommended) On the same Advanced DNS tab add an **SPF TXT record** to prevent your forwarded "from" address from being silently dropped by the receiving Gmail's spam filter. Host `@`, Type `TXT Record`, Value `v=spf1 include:spf.efwd.registrar-servers.com ~all`.
7. **Wait 5 minutes** for the first propagation pass. Namecheap's BasicDNS publishes inside 5 minutes typically; ISP resolver caches add up to TTL (≤30 min) on top.
8. Run the verification block in `## Verification` below. If any check fails, wait another 15 minutes and re-run before debugging (DNS propagation is slower than the dashboard's "Saved" checkmark suggests).
9. Once `mailshade.org` passes verification, record the live results in the
   operator tracker. Treat any defensive domain separately according to the
   recorded legal/domain decision.

## Verification

Run this block for the production domain:

```sh
DOMAIN=mailshade.org

# 1. Apex + www + auth all resolve to the prod VPS
dig +short "$DOMAIN" A             # expect: 159.198.66.186
dig +short "www.$DOMAIN" A         # expect: 159.198.66.186
dig +short "auth.$DOMAIN" A        # expect: 159.198.66.186

# 2. MX records are Namecheap email-forwarding (jellyfish.systems)
dig +short "$DOMAIN" MX            # expect: a row containing mx1-hosting.jellyfish.systems

# 3. SPF record (optional step 6)
dig +short "$DOMAIN" TXT | grep -i spf  # expect: "v=spf1 include:spf.efwd.registrar-servers.com ~all"

# 4. End-to-end mail delivery — send a test from another address to each forwarder
echo "test from runbook $(date -u +%FT%TZ)" | mail -s "[runbook] hello@$DOMAIN" "hello@$DOMAIN"
# Repeat for support@ privacy@ security@ dmca@. Each must arrive in <operator-personal-inbox>@gmail.com within 60s.
```

- `dig +short` for `@`, `www`, `auth` returns **exactly** `159.198.66.186` for
  `mailshade.org` (no unexpected destinations).
- `dig +short MX` returns at least one row containing `jellyfish.systems` (Namecheap's forwarding MX cluster; Namecheap historically also used `mx1.privateemail.com` for paid Private Email — if you see that, you accidentally enabled the paid product and are being charged $1.49/mo, cancel it).
- All five test emails arrive in the operator's personal Gmail within 60 seconds. Subject line `[runbook] hello@mailshade.org` is searchable.
- Browse to `https://mailshade.org` in a private window: it either renders the production landing OR returns the nginx default page on the VPS, **not** a Namecheap parking page (parking page = DNS step 4 was not saved).
- The two launch-tracker checkboxes `- [ ] DNS A-records live` and `- [ ] Email forwarding live` are ticked.

## Done when

> Owning DoD (DNS): operator-action: Namecheap DNS A-records @, www, auth → 159.198.66.186 verified live (manual if no Namecheap API key is available)
>
> Owning DoD (Email forwarding): operator-action: Email forwarding configured in Namecheap dashboard for hello@, support@, privacy@, security@, dmca@ → personal inbox
