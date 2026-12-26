import { WELCOME_FILES as starters, WELCOME_NOTE } from "../../src/features/projects/welcomeNote"

export { WELCOME_NOTE }
export const WELCOME_FILES = [
  ...starters,
  ...Array.from({ length: 150 }, (_, index) => {
    const name = `note-${String(index).padStart(3, "0")}`
    return { path: `Research/${name}.mdx`, content: `# ${name}\n` }
  }),
]
