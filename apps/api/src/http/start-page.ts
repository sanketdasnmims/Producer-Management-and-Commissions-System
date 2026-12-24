/** The address with no app in it. It only points to the two apps. */
export const startPage = (note: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Choose an app</title><link rel="icon" href="/operations/icon.svg"><style>
body{font:16px/1.5 system-ui,sans-serif;color:#14202e;background:#fff;margin:0;padding:12vh 1.5rem}
main{max-width:46rem;margin:auto}h1{font-size:1.75rem;margin:0 0 1.5rem}
a{display:block;padding:1.25rem 0;border-top:1px solid #dfe4ea;color:inherit;text-decoration:none}
a:last-of-type{border-bottom:1px solid #dfe4ea}a strong{color:#1d5fd0;font-size:1.15rem}a:hover strong{text-decoration:underline}
span{display:block;color:#566373}</style></head><body><main><h1>Choose an app</h1>
<a href="/portal/"><strong>Producer portal</strong><span>For producers and agencies: pay, business, where you can sell, questions.</span></a>
<a href="/operations/"><strong>Operations</strong><span>For the carrier: onboarding, producers, commission plans, payment runs.</span></a>
<p><span>${note}</span></p></main></body></html>`;
