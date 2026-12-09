// The two plain pages of webshard: the home page at the root of the app origin, for whoever types
// the domain or opens a link cut short, and the one 404. Static, self-contained (inline style,
// the mark inline), no script, in Italian or English by the browser's first language like the
// review page. Neither says anything about the install or its mocks.

/** The languages the pages speak. */
export type Lang = 'en' | 'it';

/** The language of a request: Italian when the browser asks for it first, English otherwise. */
export function language(request: Request): Lang {
	const first = (request.headers.get('Accept-Language') ?? '').split(',')[0].trim();
	return /^it\b/i.test(first) ? 'it' : 'en';
}

const REPO = 'https://github.com/essedev/webshard';

const TEXT = {
	en: {
		homeTitle: 'webshard',
		homeLead: 'Pages here open only from their own link.',
		homeBody:
			'A link to a page ends with a long code. If yours does not open, check that it arrived whole.',
		manage: 'Manage',
		source: 'webshard is open source',
		notFoundTitle: 'Not found',
		notFoundLead: 'This link does not open anything.',
		notFoundBody:
			'It may be incomplete, or the page was removed or has expired. Ask whoever sent it for a new one.',
	},
	it: {
		homeTitle: 'webshard',
		homeLead: 'Qui le pagine si aprono solo dal loro link.',
		homeBody:
			'Il link di una pagina finisce con un codice lungo. Se il tuo non si apre, controlla che sia arrivato intero.',
		manage: 'Gestione',
		source: 'webshard è open source',
		notFoundTitle: 'Non trovato',
		notFoundLead: 'Questo link non apre niente.',
		notFoundBody:
			'Forse è incompleto, oppure la pagina è stata rimossa o è scaduta. Chiedi un link nuovo a chi te lo ha mandato.',
	},
};

// The review page's tokens and type, inline: the 404 is also served on a mock's own host, where
// the app's stylesheets are not. Sora loads on the app origin and falls back elsewhere.
const STYLE = `@font-face{font-family:Sora;src:url('/_c/sora.woff2') format('woff2');font-weight:100 800;font-display:swap}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{display:grid;place-items:center;padding:24px 16px;background:#f3f5f8;color:#0e1726;font:15px/24px Sora,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
main{width:min(440px,100%);display:flex;flex-direction:column;gap:12px}
.mark{display:flex;align-items:center;gap:10px;margin-bottom:20px;font-size:20px;font-weight:600;letter-spacing:-.045em}
.mark svg{width:28px;height:28px}
h1{margin:0;text-wrap:balance;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-.01em}
p{margin:0;color:#5a6577;text-wrap:pretty}
nav{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:20px;font-size:13px}
a{color:#2f6bff;text-decoration:none;font-weight:600}
a:hover{text-decoration:underline;text-underline-offset:3px}`;

const MARK =
	'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="#0e1726"/><path d="M8 56V38l18 18Z" fill="#2f6bff"/></svg>';

/** The policy of both pages: no script at all, the inline style only. Framing stays allowed: the
 * 404 also answers inside the review page's frame. */
export const PAGE_CSP = [
	"default-src 'none'",
	"style-src 'unsafe-inline'",
	"font-src 'self'",
	"img-src 'self'",
	"base-uri 'none'",
	"form-action 'none'",
].join('; ');

function page(lang: Lang, title: string, lead: string, body: string, links: string): string {
	return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" type="image/svg+xml" href="/_c/favicon.svg">
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="mark">${MARK}<span>webshard</span></div>
<h1>${lead}</h1>
<p>${body}</p>
${links ? `<nav>${links}</nav>` : ''}
</main>
</body>
</html>`;
}

/** The home page: what this server is and how its links work, with the way to manage it. */
export function homePage(lang: Lang): string {
	const t = TEXT[lang];
	return page(
		lang,
		t.homeTitle,
		t.homeLead,
		t.homeBody,
		`<a href="/_app/">${t.manage}</a><a href="${REPO}" rel="noopener">${t.source}</a>`,
	);
}

/** The 404: the same for every reason a link does not open, so none of them can be told apart. */
export function notFoundPage(lang: Lang): string {
	const t = TEXT[lang];
	return page(lang, t.notFoundTitle, t.notFoundLead, t.notFoundBody, '');
}
