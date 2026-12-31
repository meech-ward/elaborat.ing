/** The file is not in the project (a remembered tab whose file is gone, for example). */
export class MissingFileError extends Error {
  constructor(readonly path: string) {
    super(`${path} is not in this project.`)
    this.name = "MissingFileError"
  }
}
