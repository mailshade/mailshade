# Mockups (SVG)

## 1. Popup — main view

```svg
<svg viewBox="0 0 360 440" xmlns="http://www.w3.org/2000/svg" style="background:#FFFFFF;border-radius:16px;border:1px solid #E4E6EB;font-family:-apple-system,Inter,sans-serif">
  <!-- Header -->
  <text x="16" y="28" font-size="15" font-weight="600" fill="#0F1115">🛡 Mailshade</text>
  <text x="340" y="28" font-size="14" fill="#566071" text-anchor="end">⚙</text>
  <line x1="0" y1="48" x2="360" y2="48" stroke="#E4E6EB"/>

  <!-- TODAY label -->
  <text x="16" y="72" font-size="11" font-weight="600" fill="#566071">TODAY</text>

  <!-- 3 KPI cards -->
  <g>
    <rect x="16" y="82" width="100" height="80" rx="8" fill="#F6F7F9"/>
    <text x="66" y="120" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">12</text>
    <text x="66" y="142" font-size="10" font-weight="600" fill="#566071" text-anchor="middle">TRACKERS</text>
    <text x="66" y="154" font-size="10" fill="#566071" text-anchor="middle">BLOCKED</text>

    <rect x="130" y="82" width="100" height="80" rx="8" fill="#F6F7F9"/>
    <text x="180" y="120" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">8</text>
    <text x="180" y="142" font-size="10" font-weight="600" fill="#566071" text-anchor="middle">SENDERS</text>
    <text x="180" y="154" font-size="10" fill="#566071" text-anchor="middle">TRACKED</text>

    <rect x="244" y="82" width="100" height="80" rx="8" fill="#F6F7F9"/>
    <text x="294" y="120" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">4</text>
    <text x="294" y="142" font-size="10" font-weight="600" fill="#566071" text-anchor="middle">LINKS</text>
    <text x="294" y="154" font-size="10" fill="#566071" text-anchor="middle">STRIPPED</text>
  </g>

  <!-- This week label -->
  <text x="16" y="190" font-size="11" font-weight="600" fill="#566071">THIS WEEK · TOP TRACKERS</text>

  <!-- Top sender 1 -->
  <text x="16" y="214" font-size="13" fill="#0F1115">● HubSpot Inc.</text>
  <text x="250" y="214" font-size="13" font-weight="600" fill="#0F1115" text-anchor="end">18</text>
  <rect x="260" y="206" width="80" height="8" rx="2" fill="#E4E6EB"/>
  <rect x="260" y="206" width="80" height="8" rx="2" fill="#7C3AED"/>

  <!-- Top sender 2 -->
  <text x="16" y="238" font-size="13" fill="#0F1115">● MailChimp</text>
  <text x="250" y="238" font-size="13" font-weight="600" fill="#0F1115" text-anchor="end">12</text>
  <rect x="260" y="230" width="80" height="8" rx="2" fill="#E4E6EB"/>
  <rect x="260" y="230" width="54" height="8" rx="2" fill="#7C3AED"/>

  <!-- Top sender 3 -->
  <text x="16" y="262" font-size="13" fill="#0F1115">● ConvertKit</text>
  <text x="250" y="262" font-size="13" font-weight="600" fill="#0F1115" text-anchor="end">8</text>
  <rect x="260" y="254" width="80" height="8" rx="2" fill="#E4E6EB"/>
  <rect x="260" y="254" width="36" height="8" rx="2" fill="#7C3AED"/>

  <text x="16" y="288" font-size="12" fill="#7C3AED">Show all 14 senders…</text>

  <!-- CTA -->
  <rect x="16" y="312" width="328" height="44" rx="10" fill="#7C3AED"/>
  <text x="180" y="339" font-size="14" font-weight="600" fill="#FFFFFF" text-anchor="middle">Open full report ↗</text>

  <!-- Trial banner -->
  <rect x="16" y="372" width="328" height="40" rx="8" fill="#F0FDF4" stroke="#10B981"/>
  <text x="30" y="396" font-size="12" fill="#0F1115">✦ TRIAL: 11 days left</text>
  <text x="330" y="396" font-size="12" font-weight="600" fill="#7C3AED" text-anchor="end">Upgrade</text>
</svg>
```

## 2. Report dashboard

```svg
<svg viewBox="0 0 1000 700" xmlns="http://www.w3.org/2000/svg" style="background:#FFFFFF;border:1px solid #E4E6EB;font-family:-apple-system,Inter,sans-serif">
  <!-- Header -->
  <text x="24" y="40" font-size="18" font-weight="600" fill="#0F1115">🛡 Mailshade — Tracker Report</text>
  <text x="976" y="40" font-size="14" fill="#566071" text-anchor="end">⚙</text>
  <line x1="0" y1="60" x2="1000" y2="60" stroke="#E4E6EB"/>

  <!-- Filter bar -->
  <rect x="24" y="80" width="140" height="32" rx="6" fill="#FFFFFF" stroke="#C7CAD1"/>
  <text x="40" y="100" font-size="12" fill="#0F1115">Last 7 days ▾</text>
  <rect x="172" y="80" width="140" height="32" rx="6" fill="#FFFFFF" stroke="#C7CAD1"/>
  <text x="188" y="100" font-size="12" fill="#0F1115">All clients ▾</text>
  <rect x="824" y="80" width="120" height="32" rx="6" fill="#FFFFFF" stroke="#C7CAD1"/>
  <text x="884" y="100" font-size="12" fill="#0F1115" text-anchor="middle">Export CSV</text>

  <!-- KPI cards -->
  <rect x="24" y="132" width="230" height="80" rx="8" fill="#F6F7F9"/>
  <text x="139" y="170" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">87</text>
  <text x="139" y="194" font-size="11" font-weight="600" fill="#566071" text-anchor="middle">BLOCKED PIXELS</text>

  <rect x="266" y="132" width="230" height="80" rx="8" fill="#F6F7F9"/>
  <text x="381" y="170" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">34</text>
  <text x="381" y="194" font-size="11" font-weight="600" fill="#566071" text-anchor="middle">SENDERS UNIQUE</text>

  <rect x="508" y="132" width="230" height="80" rx="8" fill="#F6F7F9"/>
  <text x="623" y="170" font-size="28" font-weight="700" fill="#0F1115" text-anchor="middle">18</text>
  <text x="623" y="194" font-size="11" font-weight="600" fill="#566071" text-anchor="middle">LINK TRACKERS</text>

  <rect x="750" y="132" width="226" height="80" rx="8" fill="#F0FDF4"/>
  <text x="863" y="168" font-size="20" font-weight="700" fill="#10B981" text-anchor="middle">▲ +24%</text>
  <text x="863" y="194" font-size="11" font-weight="600" fill="#566071" text-anchor="middle">VS PREV. WEEK</text>

  <!-- Chart label -->
  <text x="24" y="244" font-size="12" font-weight="600" fill="#566071">ACTIVITY OVER TIME</text>

  <!-- Chart -->
  <rect x="24" y="256" width="952" height="160" rx="8" fill="#F6F7F9"/>
  <polyline points="50,400 180,380 310,350 440,320 570,300 700,250 830,280 950,260" stroke="#7C3AED" stroke-width="2.5" fill="none"/>
  <polyline points="50,400 180,380 310,350 440,320 570,300 700,250 830,280 950,260 950,410 50,410" fill="#7C3AED" opacity="0.10"/>

  <text x="50" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Mon</text>
  <text x="180" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Tue</text>
  <text x="310" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Wed</text>
  <text x="440" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Thu</text>
  <text x="570" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Fri</text>
  <text x="700" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Sat</text>
  <text x="830" y="430" font-size="10" fill="#8B95A8" text-anchor="middle">Sun</text>

  <!-- Top senders label -->
  <text x="24" y="464" font-size="12" font-weight="600" fill="#566071">TOP SENDERS</text>

  <!-- Senders table -->
  <line x1="24" y1="480" x2="976" y2="480" stroke="#E4E6EB"/>
  <text x="24" y="498" font-size="11" fill="#566071">SENDER</text>
  <text x="540" y="498" font-size="11" fill="#566071">TRACKERS</text>
  <text x="780" y="498" font-size="11" fill="#566071">LAST SEEN</text>
  <text x="900" y="498" font-size="11" fill="#566071">ACTION</text>
  <line x1="24" y1="508" x2="976" y2="508" stroke="#E4E6EB"/>

  <text x="24" y="528" font-size="13" fill="#0F1115">● HubSpot Inc.</text>
  <text x="540" y="528" font-size="13" fill="#0F1115">18 ▆▆▆▆▆</text>
  <text x="780" y="528" font-size="13" fill="#0F1115">2h ago</text>
  <rect x="900" y="514" width="72" height="22" rx="4" fill="#F6F7F9" stroke="#C7CAD1"/>
  <text x="936" y="528" font-size="11" fill="#0F1115" text-anchor="middle">Block ▾</text>

  <text x="24" y="554" font-size="13" fill="#0F1115">● MailChimp</text>
  <text x="540" y="554" font-size="13" fill="#0F1115">12 ▆▆▆▆</text>
  <text x="780" y="554" font-size="13" fill="#0F1115">4h ago</text>
  <rect x="900" y="540" width="72" height="22" rx="4" fill="#F6F7F9" stroke="#C7CAD1"/>
  <text x="936" y="554" font-size="11" fill="#0F1115" text-anchor="middle">Block ▾</text>

  <text x="24" y="580" font-size="13" fill="#0F1115">● ConvertKit</text>
  <text x="540" y="580" font-size="13" fill="#0F1115">8 ▆▆▆</text>
  <text x="780" y="580" font-size="13" fill="#0F1115">Yesterday</text>
  <rect x="900" y="566" width="72" height="22" rx="4" fill="#F6F7F9" stroke="#C7CAD1"/>
  <text x="936" y="580" font-size="11" fill="#0F1115" text-anchor="middle">Block ▾</text>

  <text x="24" y="606" font-size="13" fill="#0F1115">● ActiveCampaign</text>
  <text x="540" y="606" font-size="13" fill="#0F1115">7 ▆▆▆</text>
  <text x="780" y="606" font-size="13" fill="#0F1115">Yesterday</text>
  <rect x="900" y="592" width="72" height="22" rx="4" fill="#F6F7F9" stroke="#C7CAD1"/>
  <text x="936" y="606" font-size="11" fill="#0F1115" text-anchor="middle">Block ▾</text>

  <text x="24" y="640" font-size="11" font-style="italic" fill="#8B95A8">Free tier: showing 4 of 4 sender records (last 7 days). Upgrade to Pro for 30 senders + 90-day history.</text>
</svg>
```

## 3. Link warning modal

```svg
<svg viewBox="0 0 480 360" xmlns="http://www.w3.org/2000/svg" style="background:#FFFFFF;border-radius:12px;border:1px solid #E4E6EB;font-family:-apple-system,Inter,sans-serif">
  <!-- Icon -->
  <circle cx="240" cy="50" r="22" fill="#F59E0B"/>
  <text x="240" y="60" font-size="24" font-weight="700" fill="#FFFFFF" text-anchor="middle">!</text>

  <text x="240" y="100" font-size="17" font-weight="600" fill="#0F1115" text-anchor="middle">This link is a tracker</text>

  <!-- Original URL -->
  <text x="40" y="138" font-size="11" font-weight="600" fill="#566071">ORIGINAL URL</text>
  <rect x="40" y="148" width="400" height="32" rx="6" fill="#F6F7F9" stroke="#E4E6EB"/>
  <text x="56" y="168" font-size="12" font-family="monospace" fill="#0F1115">https://t.co/aBcDeFg</text>

  <!-- Real destination -->
  <text x="40" y="200" font-size="11" font-weight="600" fill="#566071">REAL DESTINATION</text>
  <rect x="40" y="210" width="400" height="32" rx="6" fill="#F0FDF4" stroke="#10B981"/>
  <text x="56" y="230" font-size="12" font-family="monospace" fill="#0F1115">https://example.com/article</text>

  <text x="40" y="266" font-size="11" fill="#566071">Mailshade can open the real URL without notifying the sender.</text>

  <!-- Buttons -->
  <rect x="40" y="286" width="195" height="40" rx="8" fill="#7C3AED"/>
  <text x="138" y="311" font-size="13" font-weight="600" fill="#FFFFFF" text-anchor="middle">Open directly</text>

  <rect x="245" y="286" width="195" height="40" rx="8" fill="#FFFFFF" stroke="#C7CAD1"/>
  <text x="342" y="311" font-size="13" fill="#0F1115" text-anchor="middle">Open original</text>

  <text x="40" y="346" font-size="11" fill="#8B95A8">☐ Don't show this for t.co</text>
</svg>
```

## 4. Logo

```svg
<svg viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">
  <rect width="128" height="128" rx="28" fill="#7C3AED"/>
  <path d="M64 24 L100 36 V64 C100 84 84 100 64 108 C44 100 28 84 28 64 V36 Z"
        fill="none" stroke="#FFFFFF" stroke-width="6" stroke-linejoin="round"/>
  <rect x="44" y="50" width="40" height="26" rx="3" fill="none" stroke="#FFFFFF" stroke-width="5"/>
  <path d="M44 56 L64 70 L84 56" stroke="#FFFFFF" stroke-width="5"
        fill="none" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

Концепт: shield + envelope в privacy-purple.
