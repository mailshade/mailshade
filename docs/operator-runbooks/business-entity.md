<!-- markdownlint-disable MD013 MD034 -->
# Business entity formation — LLC + EIN (US default, international fallback)

Operator-facing runbook. Run this **once**. The output is (a) a legal entity capable of opening a Polar / Stripe payout, and (b) an EIN used on tax forms and `polar-setup.md` KYC. The LLC is operator preference for liability shielding — Polar will also accept a sole proprietorship if the operator's jurisdiction does not require an entity to take card payments, so this is **not a hard gate** on Mailshade v1.0.0.

## Preconditions

- Personal SSN (US founders) or local tax ID (non-US founders) available to enter into the EIN application — IRS Form SS-4 requires it as the **Responsible Party**.
- A US mailing address. If the operator has none, the easiest path is **Stripe Atlas** (which includes a registered-agent address) or a paid registered-agent service such as Northwest ($125/yr) or LegalZoom ($249/yr).
- A credit card with **$500 + ~$140 (Delaware) OR ~$100 (Wyoming) headroom**; the EIN itself is free.
- 1–2 business days of patience: state filings are usually same-day; the IRS EIN online form returns the number immediately, but the assignment letter (CP 575) takes 4-6 weeks by physical mail.

## Steps

1. **Pick the path.** US founder + want hands-off: **Stripe Atlas** ($500 flat — entity + EIN + registered agent + Delaware filing all bundled). US founder + cost-sensitive: **direct state filing** — Wyoming (~$100/yr franchise tax) or Delaware (~$140/yr + $300 franchise). Non-US founder: **Stripe Atlas** (the only one of the three that accepts non-US Responsible Parties without an SSN — it issues the EIN by mail in 4-8 weeks) OR a local single-member entity equivalent (UK Ltd, German UG, Estonian e-Residency OÜ).
2. **(Stripe Atlas path)** Apply at <https://stripe.com/atlas>. Form fields: Company name `Mailshade LLC` (or your chosen variant), state `Delaware`, Responsible Party = the operator, business activity `Software development and distribution`. Pay $500. Skip to step 7.
3. **(Direct Delaware path)** File a Certificate of Formation at <https://corp.delaware.gov> → Online Forms → LLC → Certificate of Formation. Fields: Name `Mailshade LLC`, Registered Office = your registered agent's DE address (use Harvard Business Services $50/yr or Northwest $125/yr if you have no DE presence). Pay ~$140. Receive stamped Certificate by email same day.
4. **(Direct Wyoming path)** File Articles of Organization at <https://wyobiz.wyo.gov> → New Filing → LLC → Articles of Organization. Fields: Name `Mailshade LLC`, Principal Office, Mailing Address, Registered Agent (Wyoming Registered Agent Services $59/yr is the cheapest). Pay ~$100. Receive stamped Articles by email same day.
5. Wait for the state to email back the stamped formation document (Certificate of Formation / Articles of Organization). Save as `docs/operator-runbooks/_evidence/business-entity/<state>-articles-<YYYY-MM-DD>.pdf` (gitignored).
6. Open <https://www.irs.gov/businesses/small-businesses-self-employed/apply-for-an-employer-identification-number-ein-online>. Click **Apply Online Now** (only available **Mon-Fri 7am-10pm ET** — the IRS portal is down on weekends).
7. Fill the EIN form (SS-4 online wizard). Required fields:
   - Legal name: `Mailshade LLC` (exactly as on the stamped state filing).
   - Trade name (DBA): blank, unless you registered one.
   - Responsible Party: operator's full legal name + SSN.
   - Mailing address: the registered-agent address OR the operator's personal address.
   - Principal activity: pick **Other** → free-text `Other – software`.
   - Reason for applying: **Started a new business**.
   - First date wages will be paid: blank (single-member LLC, no employees yet).
8. Submit. The portal returns the **EIN immediately** as a 9-digit number formatted `XX-XXXXXXX`. **Download the CP 575 PDF on the confirmation screen — IT IS NOT RE-DOWNLOADABLE.** Save as `docs/operator-runbooks/_evidence/business-entity/cp575-<EIN>.pdf` (gitignored). Losing it forces a 90-day mail-in replacement request via Form 147c.
9. **(International fallback)** If outside the US and Stripe Atlas is not the right fit, complete the equivalent local entity formation (Companies House UK; Gewerbeanmeldung + Handelsregister DE; e-Residency + Estonian Business Register EE; etc.) **before** running `polar-setup.md`. Polar's KYC accepts any entity that can produce: legal name, registration number, registered address, beneficial owner ID, business bank account. See <https://stripe.com/atlas/guides> for cross-jurisdiction comparisons — the Atlas guides are useful even if you do not use Atlas itself.
10. Open a business bank account (Mercury for US LLCs is free and accepts Stripe Atlas + EIN; Wise Business for international). Note the **routing + account number** in a password manager — `polar-setup.md` step 5 asks for them at KYC.
11. Record the EIN, state of formation, formation date, and registered-agent address in the launch tracker issue under `## Business entity`.

## Verification

- IRS confirmation screen shows EIN immediately upon SS-4 submit; the CP 575 PDF downloads successfully (verify by opening it — the EIN appears in the header).
- The stamped state filing PDF (Certificate of Formation or Articles of Organization) is saved under `_evidence/business-entity/` and the entity name on it **exactly matches** the legal name entered on the EIN form (a mismatch will fail Polar KYC).
- The business bank account is open: log in to Mercury / Wise / equivalent and confirm the account dashboard renders without "Verification pending" warnings.
- The launch tracker checkbox `- [ ] Business entity formed (EIN <N>)` is ticked in the GitHub issue with the EIN's last 4 digits pasted in (never paste the full EIN into a public issue).

## Done when

> Owning DoD: operator-action: Business entity formed (LLC + EIN in USA, or local equivalent)
