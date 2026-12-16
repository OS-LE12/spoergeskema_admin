/* Opsaetning af den nye admin. Intet her er hemmeligt: adressen paa serveren staar i alle sider, der bruger den.
   Adgangen styres af serveren (worker.js) hos Cloudflare. */
window.QS_CLOUD={
  api:'https://spoergeskema-api.fko-os-le12.workers.dev',   // serverens adresse, fx https://spoergeskema-api.<dit-navn>.workers.dev (Cloudflare: Workers & Pages > spoergeskema-api)
  publicRepo:'OS-LE12/spoergeskema',   // de offentlige sider: https://os-le12.github.io/spoergeskema/
  publicDepth:1,             // antal mapper foer adressen i de offentlige sider (/spoergeskema/<adresse>/)
  live:false,                // true efter omstillingen. Saa forsvinder knappen Testside
  legacyUrl:'https://raw.githubusercontent.com/OS-LE12/spoergeskema_admin/main/data.json'
};
