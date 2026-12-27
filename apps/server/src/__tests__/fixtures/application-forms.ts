import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Submission { path: string; fields: Record<string, string[]> }

const page = (body: string) => `<!doctype html><html><head><title>Apply</title></head><body>${body}</body></html>`;
const send = (path: string) => `
  const data = new FormData(event.target); const out = {};
  for (const [k, v] of data) (out[k] ??= []).push(v instanceof File ? v.name : v);
  for (const el of document.querySelectorAll('[data-send]')) (out[el.dataset.send] ??= []).push(el.dataset.value ?? el.textContent.trim());
  await fetch('/submit${path}', { method: 'POST', body: JSON.stringify(out) });`;

/** Every kind of field on one page. */
const everything = page(`
<style>.sr { position:absolute; opacity:0; width:1px; height:1px } [role=option],[role=combobox],[role=radio] { min-height:20px; min-width:80px } [hidden]{display:none}</style>
<div class="g-recaptcha grecaptcha-badge" data-size="invisible" style="width:256px;height:60px"></div>
<form onsubmit="event.preventDefault(); (async () => { ${send("/everything")} document.body.innerHTML = '<h1>Thank you for applying!</h1><p>Application ID: APP-12345</p>'; })()">
  <label for="fn">First Name *</label><input id="fn" name="fn" required>
  <div id="ln-l">Last Name *</div><input name="ln" aria-labelledby="ln-l" aria-required="true">
  <label>Email <input type="email" name="email" required></label>
  <label for="ph">Phone</label><input id="ph" type="tel" name="phone" required>
  <label for="ctry">Country</label><select id="ctry" name="country" required><option value="">Select…</option><option value="us">United States</option><option value="in">India</option></select>
  <label for="exp">Total years of experience</label><select id="exp" name="exp" required><option value="">Choose</option><option value="a">0-2 years</option><option value="b">3-5 years</option><option value="c">6+ years</option></select>
  <fieldset><legend>Do you require visa sponsorship? *</legend>
    <label><input class="sr" type="radio" name="spons" value="1">Yes</label><label><input class="sr" type="radio" name="spons" value="0">No</label></fieldset>
  <div class="question"><div id="rl">Are you willing to relocate? *</div><div role="radiogroup" aria-labelledby="rl" aria-required="true">
    <div role="radio" aria-checked="false" tabindex="0" onclick="pick(this)">Yes</div><div role="radio" aria-checked="false" tabindex="0" onclick="pick(this)">No</div></div></div>
  <fieldset><legend>Which skills do you have? (required)</legend>
    <label><input type="checkbox" name="skills" value="ts">TypeScript</label><label><input type="checkbox" name="skills" value="pg">PostgreSQL</label><label><input type="checkbox" name="skills" value="cobol">COBOL</label></fieldset>
  <div class="field"><label for="city">City *</label><div class="select__control"><span class="single-value" data-send="city"></span><input id="city" role="combobox" aria-autocomplete="list" aria-expanded="false"></div><div id="list" role="listbox" hidden></div></div>
  <div class="field"><div class="question">Are you 18 years or older? *</div><div><button type="button" onclick="press(this)">Yes</button><button type="button" onclick="press(this)">No</button></div></div>
  <label for="start">Available start date</label><input id="start" type="date" name="start" required>
  <label for="li">LinkedIn</label><input id="li" type="url" name="linkedin" required>
  <label for="why">Why do you want to work in this position? *</label><textarea id="why" name="why"></textarea>
  <label for="g">Gender *</label><select id="g" name="gender"><option value="">Select</option><option>Male</option><option>Female</option><option>I prefer not to say</option></select>
  <span id="reveal"></span>
  <label for="ref">Referrer's name</label><input id="ref" name="referrer">
  <div class="field"><label>Resume/CV *</label><input class="sr" type="file" name="resume" required></div>
  <div class="field"><label for="cl">Cover letter</label><input id="cl" type="file" name="cover" accept=".txt"></div>
  <label><input type="checkbox" name="privacy" required> I agree to the privacy policy</label>
  <label><input type="checkbox" name="news"> Join our talent community and newsletter</label>
  <x-field></x-field>
  <button type="button">Apply with LinkedIn</button>
  <button type="submit">Submit Application</button>
</form>
<script>
  const pick = (el) => { for (const o of el.parentElement.children) o.setAttribute('aria-checked', String(o === el)); el.parentElement.dataset.send = 'relocate'; el.parentElement.dataset.value = el.textContent; };
  const press = (el) => { for (const o of el.parentElement.children) o.setAttribute('aria-pressed', String(o === el)); el.parentElement.dataset.send = 'adult'; el.parentElement.dataset.value = el.textContent; };
  const city = document.getElementById('city'), list = document.getElementById('list');
  city.addEventListener('input', () => setTimeout(() => { list.hidden = false; list.innerHTML = ''; for (const n of ['Pune, Maharashtra, India', 'Punta Cana']) { if (!n.toLowerCase().startsWith(city.value.toLowerCase().slice(0, 3))) continue; const o = document.createElement('div'); o.setAttribute('role', 'option'); o.textContent = n; o.onclick = () => { document.querySelector('.single-value').textContent = n; city.value = ''; list.hidden = true; }; list.append(o); } }, 200));
  document.querySelector('[name=spons][value="0"]').addEventListener('change', () => { document.getElementById('reveal').innerHTML = '<label for="cc">Current company *</label><input id="cc" name="company" required>'; });
  customElements.define('x-field', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<label for="z">Zip code *</label><input id="z" required>'; r.querySelector('input').oninput = (e) => { this.dataset.send = 'zip'; this.dataset.value = e.target.value; }; } });
</script>`);

/** Three steps on one page, reached from a job page, with a question only the candidate can answer. */
const wizard = page(`
<div id="app"><form><label>First name * <input name="first"></label><label>Email * <input name="email"></label></form><button onclick="step2()">Next</button></div>
<script>
  const app = document.getElementById('app'), saved = {};
  const keep = () => document.querySelectorAll('input').forEach((i) => { if (i.name) saved[i.name] = [i.value]; });
  window.step2 = () => { keep(); app.innerHTML = '<form><label>What is your badge colour? * <input name="badge" required></label><label>Phone * <input name="phone"></label></form><button onclick="step3()">Save and continue</button>'; };
  window.step3 = () => { keep(); app.innerHTML = '<form><label>City * <input name="city"></label></form><button onclick="finish()">Submit</button>'; };
  window.finish = async () => { keep(); await fetch('/submit/wizard', { method: 'POST', body: JSON.stringify(saved) }); app.innerHTML = '<p>We have received your application.</p>'; };
</script>`);

const simple = (after: string, extra = "") => page(`<form onsubmit="event.preventDefault(); (async () => { ${after} })()"><label>First name * <input name="first" required></label><label>Email * <input name="email" required></label>${extra}<button>Submit application</button></form>`);

const PAGES: Record<string, string> = {
    "/job": page('<h1>Engineer</h1><p>Great job</p><a href="/wizard">Apply now</a>'),
    "/everything": everything,
    "/wizard": wizard,
    "/frame": page('<h1>Careers</h1><iframe src="/simple" width="600" height="400"></iframe>'),
    "/simple": simple(`${send("/simple")} document.body.innerHTML = '<p>Your application has been submitted.</p>';`),
    "/silent": simple(send("/silent")),
    // None of these say that the application arrived.
    "/says-later": simple(`${send("/says-later")} document.body.innerHTML = '<h1>Almost there</h1><p>Once your application has been submitted, we will email you.</p><p>Have you already applied?</p><p>Thank you for your interest in joining us.</p>';`),
    "/toast-only": simple(`${send("/toast-only")} document.body.insertAdjacentHTML('beforeend', '<p role="status">Application submitted successfully</p>');`),
    "/mixed": simple(`${send("/mixed")} document.body.innerHTML = '<p>Thank you for applying!</p><p>Something went wrong. Your application was not saved.</p>';`),
    // The words of a real employer, which confirm it without "submitted" or "received".
    "/polite": simple(`${send("/polite")} document.body.innerHTML = '<p>Thank you for your interest in joining the Everpure team!</p><p>Now that you\u2019ve taken the first step by submitting your application, our team will carefully review your resume and qualifications.</p>';`),
    "/on-file": simple(`${send("/on-file")} document.body.innerHTML = '<p>You have already applied for this job.</p>';`),
    "/refuses": simple("document.querySelector('[name=email]').setAttribute('aria-invalid', 'true');"),
    "/captcha": simple(send("/captcha"), '<div class="h-captcha" style="width:300px;height:80px">I am human</div>'),
    "/login": page('<form><label>Email <input name="email"></label><label>Password <input type="password" name="pw"></label><button>Sign in</button></form>'),
    "/members": simple(`${send("/members")} document.body.innerHTML = '<p>Your application has been submitted.</p>';`),
    // Drawn late, with a "Sign In" link in the header and a choice that covers the "Apply" button.
    "/portal": page(`<div id="app"></div><script>setTimeout(() => {
        app.innerHTML = '<button>Sign In</button><h1>Engineer</h1><button id="apply">Apply</button><div id="choice" hidden style="position:fixed;inset:0;background:#fff"><button>Autofill with Resume</button><button id="manual">Apply Manually</button></div>';
        document.querySelector('#apply').onclick = () => { document.querySelector('#choice').hidden = false; };
        document.querySelector('#manual').onclick = () => { location.href = '/login'; };
    }, 1500)</script>`),
    // The code is valid only on the page that asked for it.
    "/code": page(`<div id="app"><label>Code <input autocomplete="one-time-code" name="otp"></label><button onclick="check()">Verify</button></div>
        <script>window.expected = String(Math.floor(100000 + Math.random() * 900000)); fetch('/code-sent', { method: 'POST', body: JSON.stringify({ code: [expected] }) });
        window.check = () => { if (document.querySelector('input').value === expected) location.href = '/simple'; };</script>`),
    // Its own address, and it stays a sign-in page for someone who is signed in already.
    "/portal-login": page(`<form onsubmit="event.preventDefault(); document.cookie = 'portal=SESSION; path=/'; localStorage.setItem('portal', 'SESSION'); location.href = '/portal-home'">
        <label>Email <input name="email"></label><label>Password <input type="password" name="pw"></label><button>Sign in</button></form>`),
    // The last page has no fields, and its button is called "Apply now".
    "/apply-last": page(`<div id="app"><form><label>First name * <input name="first" required></label><label>Email * <input name="email" required></label></form><button onclick="last()">Next</button></div>
        <script>const app = document.getElementById('app'); window.last = () => { const first = document.querySelector('[name=first]').value; app.innerHTML = '<p>Almost done</p><button>Apply now</button>';
        app.querySelector('button').onclick = async () => { await fetch('/submit/apply-last', { method: 'POST', body: JSON.stringify({ first: [first] }) }); app.innerHTML = '<p>Your application has been submitted.</p>'; }; };</script>`),
    "/portal-home": page("<h1>Welcome back</h1><p>Your profile</p>"),
    "/gated": simple(`${send("/gated")} document.body.innerHTML = '<p>Your application has been submitted.</p>';`),
    "/gated-later": page('<form><label>First name * <input name="first" required></label><label>Email * <input name="email" required></label></form><button onclick="location.href = \'/gated\'">Next</button>'),
    "/closed": page("<h1>This job is no longer available</h1>"),
    "/otp": page(`<label>Code <input autocomplete="one-time-code" name="otp"></label><button onclick="if (document.querySelector('input').value === '482913') location.href = '/simple'">Verify</button>`),
};

/** A stand-in for employers' sites, so that tests never contact a real one. */
export async function startForms() {
    const submissions: Submission[] = [];
    let session = 1;
    const server = http.createServer((request, response) => {
        const path = request.url!.split("?")[0]!;
        if (request.method === "POST") {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
                submissions.push({ path: path.replace("/submit", ""), fields: JSON.parse(body) });
                response.end("{}");
            });
            return;
        }
        if (path === "/members" && !/signed_in=1/.test(request.headers.cookie ?? "")) {
            response.writeHead(200, { "Content-Type": "text/html" });
            response.end(PAGES["/login"]!.replace("<form>", `<form onsubmit="event.preventDefault(); document.cookie = 'signed_in=1; path=/'; location.reload()">`));
            return;
        }
        if (path === "/gated" && !(request.headers.cookie ?? "").includes(`portal=portal-session-${session}`)) {
            response.writeHead(302, { Location: "/portal-login" });
            response.end();
            return;
        }
        response.writeHead(PAGES[path] ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
        response.end((PAGES[path] ?? "").replaceAll("SESSION", `portal-session-${session}`));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, submissions, expireSessions: () => { session++; }, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
