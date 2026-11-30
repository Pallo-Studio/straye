// straye.dev's one piece of code: POST /api/contact, the contact form. Every other path is a static page from
// dist/ (Workers Static Assets serves those without running this). A message is checked, held to a rate limit per
// address, and emailed to the team from hello@straye.dev with the sender as reply-to.

type Env = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  EMAIL: { send(message: Record<string, unknown>): Promise<{ messageId: string }> };
  CONTACT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  CONTACT_TO: string;
};

const TOPICS = new Set(["Agency plan", "Self-hosting", "Billing", "Something else"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const answer = (body: Record<string, unknown>, status = 200) => Response.json(body, { status });
const clean = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const html = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");

async function contact(request: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return answer({ error: "Send the form as JSON." }, 400);
  }
  // The hidden field only bots fill in: answer as if it went, send nothing.
  if (clean(body.company, 200)) return answer({ sent: true });
  const name = clean(body.name, 200);
  const email = clean(body.email, 200);
  const message = clean(body.message, 5000);
  const topic = TOPICS.has(clean(body.topic, 40)) ? clean(body.topic, 40) : "Something else";
  if (!name || !email || !message) return answer({ error: "Add your name, email and a message." }, 400);
  if (!EMAIL.test(email)) return answer({ error: "That email doesn't look right." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await env.CONTACT_LIMIT.limit({ key: ip });
  if (!success) return answer({ error: "That's a lot of messages. Try again in a minute." }, 429);
  try {
    await env.EMAIL.send({
      from: { email: "hello@straye.dev", name: "Straye site" },
      to: env.CONTACT_TO,
      replyTo: { email, name },
      subject: `${topic}: ${name}`,
      text: `${message}\n\n${name} <${email}>\nTopic: ${topic}`,
      html: `<p>${html(message)}</p><p>${html(name)} &lt;${html(email)}&gt;<br>Topic: ${html(topic)}</p>`,
    });
  } catch (error) {
    console.error("contact form: send failed", error);
    return answer({ error: "Couldn't send that. Try again, or email hello@straye.dev." }, 502);
  }
  return answer({ sent: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/contact") {
      if (request.method !== "POST") return answer({ error: "Use POST." }, 405);
      return contact(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
