import { request, type FullConfig } from "@playwright/test";

import { account } from "./support";

/**
 * Make sure the stack is ready: the API answers, and a credit-risk model is active (the
 * journeys inspect a real score). Activation goes through the API as the seeded administrator,
 * exactly as the Risk models page does.
 */
export default async function globalSetup(config: FullConfig) {
  try {
    await prepare(config);
  } catch (error) {
    // Surface the reason as a GitHub annotation; job logs need repository admin rights.
    if (process.env.CI) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`::error title=E2E global setup::${message.replace(/\s+/g, " ")}\n`);
    }
    throw error;
  }
}

async function prepare(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://127.0.0.1:8090";
  const api = await request.newContext({ baseURL });
  try {
    const ready = await api.get("/health/ready");
    if (!ready.ok()) throw new Error(`The stack at ${baseURL} is not ready: ${ready.status()}`);

    const admin = account("ADMIN");
    const signIn = await api.post("/api/v1/auth/login", {
      data: { email: admin.email, password: admin.password },
    });
    if (!signIn.ok()) throw new Error(`Seeded admin could not sign in: ${signIn.status()}`);
    const { access_token: token } = (await signIn.json()) as { access_token: string };
    const headers = { Authorization: `Bearer ${token}` };

    const models = (await (await api.get("/api/v1/models", { headers })).json()) as Array<{
      id: string;
      status: string;
    }>;
    if (models.some((model) => model.status === "ACTIVE")) return;
    const candidate = models.find((model) => model.status === "CANDIDATE");
    if (!candidate) {
      throw new Error(
        "No model is registered. From ml/, run evaluate and register (TESTING.md §4).",
      );
    }
    const activated = await api.post(`/api/v1/models/${candidate.id}/activate`, { headers });
    if (!activated.ok()) throw new Error(`Model activation failed: ${activated.status()}`);
  } finally {
    await api.dispose();
  }
}
