/**
 * Grab 'N Go Bar — Footer Section (Wix Custom Element)
 * Tag Name in Wix Editor:  ggb-footer
 * File path in Wix Velo:   public/custom-elements/ggb-footer.js
 */

const DEFAULT_CONFIG = {
  homeUrl: 'https://www.grabngobar.store/',
  aboutUrl:
    'https://www.grabngobar.store/our-story-qx9pld7jk5stfa2me8rghvcn6bzuw4yhqx9pld7jk5stfa2me8rghvcn6bzuw4yhoct13',
  // Replace with your live "Be a Distributor" URL, or set via Wix Editor -> Set Attributes -> distributor-url
  distributorUrl: '#be-a-distributor',
  webAppUrl: 'https://www.grabngobar.com/',
  logoUrl:
    'https://static.wixstatic.com/media/6fd90b_7b532f8c269843b5aaa39a2ecb98d36a~mv2.png',
  qrUrl:
    'https://static.wixstatic.com/media/6fd90b_6611336c18744ac79b9c47135c025515~mv2.png',
};

class GrabNGoFooter extends HTMLElement {
  static get observedAttributes() {
    return [
      'home-url',
      'about-url',
      'distributor-url',
      'webapp-url',
      'logo-url',
      'qr-url',
    ];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    this.ensureFontLoaded();
    this.render();
  }

  ensureFontLoaded() {
    const fontId = 'ggb-footer-roboto';
    if (document.getElementById(fontId)) {
      return;
    }

    const link = document.createElement('link');
    link.id = fontId;
    link.rel = 'stylesheet';
    link.href =
      'https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap';
    document.head.appendChild(link);
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue !== newValue) {
      this.render();
    }
  }

  getConfigValue(attributeName, fallbackValue) {
    const rawValue = this.getAttribute(attributeName);
    if (rawValue && rawValue.trim().length > 0) {
      return rawValue.trim();
    }
    return fallbackValue;
  }

  escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  render() {
    const homeUrl = this.escapeHtml(
      this.getConfigValue('home-url', DEFAULT_CONFIG.homeUrl)
    );
    const aboutUrl = this.escapeHtml(
      this.getConfigValue('about-url', DEFAULT_CONFIG.aboutUrl)
    );
    const distributorUrl = this.escapeHtml(
      this.getConfigValue('distributor-url', DEFAULT_CONFIG.distributorUrl)
    );
    const webAppUrl = this.escapeHtml(
      this.getConfigValue('webapp-url', DEFAULT_CONFIG.webAppUrl)
    );
    const logoUrl = this.escapeHtml(
      this.getConfigValue('logo-url', DEFAULT_CONFIG.logoUrl)
    );
    const qrUrl = this.escapeHtml(
      this.getConfigValue('qr-url', DEFAULT_CONFIG.qrUrl)
    );

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          --bg: #ffffff;
          --ink: #1a1a1a;
          --muted: #757575;
          --faint: #a0a0a0;
          --line: #eaeae6;
          --orange: #ff5500;

          display: block;
          width: 100%;
          box-sizing: border-box;
          font-family: 'Roboto', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          color: var(--ink);
          -webkit-font-smoothing: antialiased;
        }

        *, *::before, *::after {
          box-sizing: border-box;
        }

        .wrap {
          width: 100%;
          background: var(--bg);
          border-top: 1px solid var(--line);
          container-type: inline-size;
        }

        .inner {
          width: 100%;
          max-width: 1080px;
          margin: 0 auto;
          padding: 28px 20px;
        }

        /* 3-zone horizontally balanced strip with crisp vertical dividers */
        .layout {
          display: grid;
          grid-template-columns: 168px minmax(0, 1fr) 156px;
          align-items: center;
        }

        /* Zone 1: Logo */
        .brand-zone {
          padding-right: 28px;
          border-right: 1px solid var(--line);
          display: flex;
          align-items: center;
          justify-content: flex-start;
        }

        .logo-link {
          display: inline-block;
          text-decoration: none;
          transition: opacity 160ms ease;
        }

        .logo-link:hover {
          opacity: 0.85;
        }

        .logo-link:focus-visible {
          outline: 2px solid var(--orange);
          outline-offset: 4px;
        }

        .logo-img {
          display: block;
          width: 110px;
          height: auto;
          object-fit: contain;
        }

        /* Zone 2: Menu + System */
        .nav-zone {
          padding: 4px 36px;
          display: grid;
          grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
          gap: 32px;
          align-items: start;
        }

        .nav-group {
          display: flex;
          flex-direction: column;
        }

        .group-accent {
          width: 20px;
          height: 2px;
          background: var(--orange);
          margin-bottom: 10px;
        }

        .group-head {
          display: flex;
          align-items: baseline;
          gap: 8px;
          flex-wrap: wrap;
          margin-bottom: 12px;
        }

        .group-title {
          margin: 0;
          font-size: 13px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--ink);
        }

        .group-sub {
          font-size: 12px;
          font-weight: 400;
          color: var(--muted);
        }

        .nav-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }

        .nav-link {
          position: relative;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          width: fit-content;
          padding: 4px 0;
          font-size: 15px;
          font-weight: 400;
          color: var(--ink);
          text-decoration: none;
          transition: color 150ms ease;
        }

        .nav-link::after {
          content: '';
          position: absolute;
          left: 0;
          bottom: 2px;
          width: 100%;
          height: 1.5px;
          background: var(--orange);
          transform: scaleX(0);
          transform-origin: left center;
          transition: transform 180ms ease;
        }

        .nav-link:hover {
          color: var(--orange);
        }

        .nav-link:hover::after,
        .nav-link:focus-visible::after {
          transform: scaleX(1);
        }

        .nav-link:focus-visible {
          outline: 2px solid var(--orange);
          outline-offset: 4px;
        }

        .ext-arrow {
          width: 14px;
          height: 14px;
          flex-shrink: 0;
          color: var(--orange);
          transition: transform 150ms ease;
        }

        .nav-link:hover .ext-arrow {
          transform: translate(2px, -2px);
        }

        .disabled-item {
          display: inline-block;
          padding: 4px 0;
          font-size: 15px;
          font-weight: 400;
          color: var(--faint);
          cursor: default;
          user-select: none;
        }

        /* Zone 3: Sharp Orange-Outlined QR Block (scan-only, non-clickable) */
        .qr-zone {
          padding-left: 28px;
          border-left: 1px solid var(--line);
          display: flex;
          justify-content: flex-end;
        }

        .qr-box {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          padding: 10px 10px 8px;
          border: 1px solid var(--orange);
          border-radius: 3px;
          background: var(--bg);
        }

        .qr-img {
          width: 92px;
          height: 92px;
          display: block;
          object-fit: contain;
        }

        .qr-label {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--orange);
        }

        /* Tablet (<= 780px) */
        @container (max-width: 780px) {
          .layout {
            grid-template-columns: 1fr auto;
            gap: 24px;
            align-items: start;
          }

          .brand-zone {
            grid-column: 1 / -1;
            padding: 0 0 20px;
            border-right: none;
            border-bottom: 1px solid var(--line);
          }

          .nav-zone {
            padding: 0;
            gap: 24px;
          }

          .qr-zone {
            padding-left: 24px;
          }
        }

        /* Mobile (<= 540px): pair Logo + QR on Row 1, stack Menu + System compactly below */
        @container (max-width: 540px) {
          .inner {
            padding: 20px 16px;
          }

          .layout {
            grid-template-columns: 1fr auto;
            gap: 20px 0;
            align-items: stretch;
          }

          .brand-zone {
            grid-column: 1;
            grid-row: 1;
            padding: 0 16px 18px 0;
            border-right: none;
            border-bottom: 1px solid var(--line);
            display: flex;
            align-items: center;
          }

          .logo-img {
            width: 88px;
          }

          .qr-zone {
            grid-column: 2;
            grid-row: 1;
            padding: 0 0 18px 0;
            border-left: none;
            border-top: none;
            border-bottom: 1px solid var(--line);
            display: flex;
            align-items: center;
            justify-content: flex-end;
          }

          .qr-box {
            padding: 7px 7px 6px;
            gap: 5px;
          }

          .qr-img {
            width: 70px;
            height: 70px;
          }

          .qr-label {
            font-size: 10px;
          }

          .nav-zone {
            grid-column: 1 / -1;
            grid-row: 2;
            padding: 0;
            grid-template-columns: 1fr;
            gap: 18px;
          }

          .group-accent {
            margin-bottom: 8px;
          }

          .group-head {
            margin-bottom: 8px;
          }

          .nav-list {
            gap: 0;
          }

          .nav-link,
          .disabled-item {
            min-height: 36px;
            display: inline-flex;
            align-items: center;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          *, *::before, *::after {
            transition-duration: 0.01ms !important;
          }
        }
      </style>

      <footer class="wrap" role="contentinfo" aria-label="Footer">
        <div class="inner">
          <div class="layout">
            <!-- Logo -->
            <div class="brand-zone">
              <a class="logo-link" href="${homeUrl}" aria-label="Grab 'N Go Bar">
                <img
                  class="logo-img"
                  src="${logoUrl}"
                  alt="Grab 'N Go Bar"
                  loading="lazy"
                  decoding="async"
                />
              </a>
            </div>

            <!-- Menu & System -->
            <div class="nav-zone">
              <nav class="nav-group" aria-label="Menu">
                <div class="group-accent" aria-hidden="true"></div>
                <div class="group-head">
                  <h2 class="group-title">Menu</h2>
                </div>
                <ul class="nav-list">
                  <li><a class="nav-link" href="${homeUrl}">Home</a></li>
                  <li><a class="nav-link" href="${aboutUrl}">About us</a></li>
                  <li><a class="nav-link" href="${distributorUrl}">Be a Distributor</a></li>
                </ul>
              </nav>

              <nav class="nav-group" aria-label="System">
                <div class="group-accent" aria-hidden="true"></div>
                <div class="group-head">
                  <h2 class="group-title">System</h2>
                  <span class="group-sub">(For Operator Only)</span>
                </div>
                <ul class="nav-list">
                  <li>
                    <a
                      class="nav-link"
                      href="${webAppUrl}"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>Website App</span>
                      <svg class="ext-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" aria-hidden="true">
                        <path d="M4.5 11.5L11.5 4.5" />
                        <path d="M5.5 4.5H11.5V10.5" />
                      </svg>
                    </a>
                  </li>
                  <li>
                    <span class="disabled-item" aria-disabled="true">Android App (Coming Soon)</span>
                  </li>
                </ul>
              </nav>
            </div>

            <!-- QR (Scan Only) -->
            <div class="qr-zone">
              <div class="qr-box">
                <img
                  class="qr-img"
                  src="${qrUrl}"
                  alt="Grab 'N Go Bar QR code"
                  loading="lazy"
                  decoding="async"
                />
                <span class="qr-label">Scan Me</span>
              </div>
            </div>
          </div>
        </div>
      </footer>
    `;
  }
}

if (!customElements.get('ggb-footer')) {
  customElements.define('ggb-footer', GrabNGoFooter);
}
