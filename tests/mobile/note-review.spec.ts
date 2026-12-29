import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"

test("the shared phone editor proposes and accepts source without a native review capability", { tag: "@ordinary-editor" }, async ({page}) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  const source = "# Review\n\nA quiet morning."
  await project.createProject(id, "Field notebook")
  await project.saveFiles(id, crypto.randomUUID(), [{op:"put",path:"field.md",content:source}])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/field.md`, APP_URL).href)
  const panel = page.getByRole("tabpanel", {name:"field.md"})
  const frame = panel.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText("A quiet morning.")).toBeVisible()
  await page.getByRole("button", {name:"File actions",exact:true}).tap()
  await page.getByRole("menuitem", {name:"Suggest changes",exact:true}).tap()
  const review = page.getByRole("region", {name:"Suggestions",exact:true})
  await expect(review.getByRole("heading", {name:"Suggesting",exact:true})).toBeVisible()
  await frame.getByText("A quiet morning.").tap()
  await page.keyboard.insertText("Birdsong")
  await expect(review.getByRole("button", {name:"Accept suggestion",exact:true})).toBeEnabled()
  await expect(review.getByRole("status")).toHaveText("Suggestions saved to the project.")
  expect(fake.server.content(id, "field.md")).toBe(source)
  await review.getByRole("button", {name:"Accept suggestion",exact:true}).tap()
  await expect.poll(() => fake.server.content(id, "field.md")).toContain("Birdsong")
  await expect(review.getByRole("button", {name:"Return to editing",exact:true})).toBeEnabled()
})
