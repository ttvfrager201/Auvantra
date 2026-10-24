import { test, expect, type Page } from "@playwright/test";
async function signup(page: Page) {
  const email = "agentos." + crypto.randomUUID() + "@example.test";
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Jamie Morgan");
  await page.getByLabel("Business name").fill("Portable Business");
  await page.getByLabel("Email address").fill(email);
  await page
    .getByLabel("Password", { exact: true })
    .fill("correct-horse-battery-staple");
  await page
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Workspace overview" }),
  ).toBeVisible();
  return email;
}
test("Supabase signup, workspace, persisted session, logout and login", async ({
  page,
}) => {
  const email = await signup(page);
  const response = await page.request.get("/api/workspace");
  const state = await response.json();
  expect(state.viewer.email).toBe(email);
  expect(state.viewer.role).toBe("owner");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Workspace overview" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/login/);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/login/);
  await page.getByLabel("Email address").fill(email);
  await page
    .getByLabel("Password", { exact: true })
    .fill("correct-horse-battery-staple");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Workspace overview" }),
  ).toBeVisible();
  const after = await (await page.request.get("/api/workspace")).json();
  expect(after.viewer.orgId).toBe(state.viewer.orgId);
  expect(after.agents[0].id).toBe(state.agents[0].id);
});
test("separate Supabase accounts cannot see each other’s local simulator tasks", async ({
  page,
  browser,
}) => {
  await signup(page);
  await page.goto("/dashboard/integrations");
  await page.getByRole("button", { name: "Connect simulator" }).first().click();
  await expect(
    page.getByRole("button", { name: "Disconnect simulator" }),
  ).toHaveCount(1);
  await page.goto("/dashboard/tasks");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await page
    .getByLabel("Task name", { exact: true })
    .fill("Private cleaning inquiry");
  await page.getByLabel("Customer email").fill("customer@example.test");
  await page
    .getByLabel("Customer inquiry")
    .fill("Please help me with a house cleaning quote.");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Review actions", exact: true }),
  ).toBeVisible();
  const state = await (await page.request.get("/api/workspace")).json();
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signup(otherPage);
  expect(
    (await otherPage.request.get("/api/tasks/" + state.tasks[0].id)).status(),
  ).toBe(404);
  const theirs = await (await otherPage.request.get("/api/workspace")).json();
  expect(theirs.tasks).toHaveLength(0);
  expect(theirs.viewer.orgId).not.toBe(state.viewer.orgId);
  await other.close();
});
test("forged local cookie cannot authenticate and invalid confirmation cannot redirect externally", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "agentos_session",
      value: "forged-token",
      domain: "localhost",
      path: "/",
    },
  ]);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/login/);
  await page.goto("/auth/callback?code=invalid&next=https://example.com");
  await expect(page).toHaveURL(/\/login\?error=confirmation/);
  await expect(
    page.getByRole("alert").filter({ hasText: "invalid or expired" }),
  ).toContainText("invalid or expired");
  expect((await page.request.get("/api/workspace")).status()).toBe(401);
});
test("email confirmation response is presented without entering a protected page", async ({
  page,
}) => {
  await page.route("**/api/auth/signup", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, confirmationRequired: true }),
    }),
  );
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Jamie Morgan");
  await page.getByLabel("Business name").fill("Portable Business");
  await page.getByLabel("Email address").fill("synthetic@example.test");
  await page
    .getByLabel("Password", { exact: true })
    .fill("correct-horse-battery-staple");
  await page
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("Check your inbox");
  await expect(page).toHaveURL(/signup/);
});

test("Supabase employee CRUD, owner quota, persisted edits, and archive", async ({
  page,
}) => {
  await signup(page);
  await page.goto("/dashboard/agents");
  await page
    .getByRole("button", { name: "Add employee", exact: true })
    .first()
    .click();
  await page.getByLabel("Employee name").fill("Riley");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add employee", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Employee limit reached" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.goto("/dashboard/billing");
  await page.getByRole("button", { name: "Try Starter in demo" }).click();
  await expect(page.getByRole("status")).toContainText("Demo plan updated");
  await page.goto("/dashboard/agents");
  await page
    .getByRole("button", { name: "Add employee", exact: true })
    .first()
    .click();
  await page.getByLabel("Employee name").fill("Riley");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add employee", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Riley", exact: true }),
  ).toBeVisible();
  const agents = await (await page.request.get("/api/agents")).json();
  const riley = agents.find((a: { name: string }) => a.name === "Riley");
  expect(riley.id).toBeTruthy();
  await page.getByRole("button", { name: "Edit Riley", exact: true }).click();
  await page.getByLabel("Employee name").fill("Riley updated");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Riley updated", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Riley updated", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Pause Riley updated", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Resume Riley updated", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Edit Riley updated", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Archive employee", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Riley updated", exact: true }),
  ).toHaveCount(0);
  expect((await page.request.get("/api/agents/" + riley.id)).status()).toBe(
    404,
  );
});

test("another signed-in owner cannot edit or archive a foreign employee", async ({
  page,
  browser,
}) => {
  await signup(page);
  const [agent] = await (await page.request.get("/api/agents")).json();
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signup(otherPage);
  const origin = "http://localhost:3100";
  expect(
    (
      await otherPage.request.patch("/api/agents/" + agent.id, {
        headers: { Origin: origin },
        data: { name: "Hijacked" },
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await otherPage.request.delete("/api/agents/" + agent.id, {
        headers: { Origin: origin },
        data: {},
      })
    ).status(),
  ).toBe(404);
  expect(
    (await (await page.request.get("/api/agents/" + agent.id)).json()).name,
  ).toBe("Alex");
  await other.close();
});
