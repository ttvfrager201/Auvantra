export function firstTask(app: { slug: string; name: string }) {
  const slug = app.slug.toLowerCase();
  if (slug === "gmail")
    return "Summarize up to 5 emails received today in Gmail. Do not send, edit, archive, or delete anything.";
  if (slug.includes("monday"))
    return "List up to 5 boards in my existing Monday.com workspace and briefly explain what each is for. Do not create or modify anything.";
  if (slug.includes("sheet"))
    return "Find one Google spreadsheet I can access and summarize its sheet names and column headers. Do not edit anything.";
  if (slug.includes("github"))
    return "List up to 5 repositories I can access in GitHub and summarize what each is for. Do not create or modify anything.";
  if (slug.includes("calendar"))
    return "Summarize up to 5 events on my calendar today. Do not create, edit, or cancel anything.";
  return `Show me up to 5 recent records I can access in ${app.name} and give me a short summary. Do not create, change, send, or delete anything.`;
}
