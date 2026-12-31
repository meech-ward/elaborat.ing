import { useRef, useState, type RefObject } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MAX_CATEGORY_LEVELS, type CategoryPlace, type CategoryTree, type ProjectCategory } from "@/features/project-categories"
import type { ProjectEntry } from "@/features/project-storage/library"

export type CategoryDialog =
  | { kind: "new"; parentId: string | null }
  | { kind: "rename" | "move" | "archive" | "add-projects"; categoryId: string }
  | { kind: "archived" }
  | { kind: "project"; project: ProjectEntry }

type Props = {
  dialog: CategoryDialog
  categories: readonly ProjectCategory[]
  tree: CategoryTree<ProjectCategory>
  projects: readonly ProjectEntry[]
  disabled: boolean
  returnFocus: RefObject<HTMLHeadingElement | null>
  onClose: () => void
  /** `parent` is the category it goes in; none for the top. */
  onCreate: (name: string, parent?: ProjectCategory) => Promise<void>
  onRename: (id: string, name: string) => Promise<void>
  onMove: (id: string, parent?: ProjectCategory) => Promise<void>
  /** `inside` is how many categories are archived or restored with it. */
  onArchived: (id: string, archived: boolean, inside: number) => Promise<void>
  onProjectCategories: (projectId: string, categoryIds: string[]) => Promise<void>
  onAddProject: (categoryId: string, projectId: string) => Promise<void>
}

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const errorText = "text-sm text-destructive"
const choiceRow = "flex min-h-11 cursor-pointer items-center gap-3 rounded-tool px-2 py-2 text-sm leading-5 hover:bg-muted has-[:disabled]:cursor-default has-[:disabled]:opacity-60"

/** Where a category is, nearest first: " (in Shorts, in Videos)". Nothing for one at the top. */
const placeText = (above: readonly ProjectCategory[]) => above.length > 0 ? ` (${above.map(category => `in ${category.name}`).reverse().join(", ")})` : ""

/** One category to choose in the list of them all, indented under the ones it is inside. An indent cannot be heard, so its place is said too. */
function PlaceChoice({ place, children }: { place: CategoryPlace<ProjectCategory>; children: React.ReactNode }) {
  return <Label className={choiceRow} style={{ paddingInlineStart: `${0.5 + place.above.length * 1.25}rem` }}>
    {children}
    <span className="min-w-0 break-words">{place.category.name}<span className="sr-only">{placeText(place.above)}</span></span>
  </Label>
}

function NameDialog({ category, parent, disabled, onClose, onSave, returnFocus }: {
  category?: ProjectCategory; parent?: ProjectCategory; disabled: boolean; onClose: () => void; onSave: (name: string) => Promise<void>; returnFocus?: Props["returnFocus"]
}) {
  const [name, setName] = useState(category?.name ?? "")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending || disabled || !name.trim()) return
    setPending(true)
    setError(null)
    try { await onSave(name); onClose() }
    catch (cause) { setError(message(cause)); setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent initialFocus={field} finalFocus={returnFocus} showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>{category ? `Rename ${category.name}` : parent ? `New category in ${parent.name}` : "New category"}</DialogTitle>
        <DialogDescription>Categories organize your projects for you. They do not change anyone’s access.</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)} className="flex flex-col gap-4">
        <div className="grid gap-2">
          <Label htmlFor="category-name">Category name</Label>
          <Input ref={field} id="category-name" aria-describedby="category-name-limit" value={name} disabled={pending || disabled} onChange={event => setName(event.target.value)} />
          <p id="category-name-limit" className="text-xs text-muted-foreground">Up to 160 characters.</p>
        </div>
        {error && <p role="alert" className={errorText}>{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || disabled || !name.trim()}>{pending ? "Saving…" : category ? "Save name" : "Create category"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function MoveDialog({ category, tree, disabled, onClose, onMove, returnFocus }: {
  category: ProjectCategory
} & Pick<Props, "tree" | "disabled" | "onClose" | "onMove" | "returnFocus">) {
  const { places, tooDeep } = tree.destinations(category.id)
  const current = tree.above(category.id).at(-1)?.id ?? null
  const [chosen, setChosen] = useState(current)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const parent = places.find(place => place.category.id === chosen)?.category
  // The chosen one can be moved or archived elsewhere while this is open.
  const ready = chosen !== current && (chosen === null || parent !== undefined)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending || disabled || !ready) return
    setPending(true)
    setError(null)
    try { await onMove(category.id, parent); onClose() }
    catch (cause) { setError(message(cause)); setPending(false) }
  }
  const radio = (id: string | null) => <input type="radio" name="category-parent" checked={chosen === id} disabled={pending || disabled} onChange={() => setChosen(id)} />
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent finalFocus={returnFocus} showCloseButton={false} className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Move {category.name}</DialogTitle>
        <DialogDescription>Choose where it goes. Everything in it moves with it.</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)} className="flex flex-col gap-4">
        <fieldset className="max-h-80 overflow-y-auto">
          <legend className="sr-only">Where {category.name} goes</legend>
          <Label className={choiceRow}>{radio(null)}Top level</Label>
          {places.map(place => <PlaceChoice key={place.category.id} place={place}>{radio(place.category.id)}</PlaceChoice>)}
        </fieldset>
        {(tooDeep || places.length === 0) && <p className="text-xs text-muted-foreground">{tooDeep ? `Categories go ${MAX_CATEGORY_LEVELS} levels deep, so places too far down are not listed.` : "There is no other category to put it in yet."}</p>}
        {error && <p role="alert" className={errorText}>{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || disabled || !ready}>{pending ? "Moving…" : "Move category"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function ArchiveDialog({ category, tree, disabled, onClose, onArchived, returnFocus }: {
  category: ProjectCategory
} & Pick<Props, "tree" | "disabled" | "onClose" | "onArchived" | "returnFocus">) {
  const inside = tree.countInside(category.id)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const archive = async () => {
    if (pending || disabled) return
    setPending(true)
    setError(null)
    try { await onArchived(category.id, true, inside); onClose() }
    catch (cause) { setError(message(cause)); setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent finalFocus={returnFocus} showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>Archive {category.name}</DialogTitle>
        <DialogDescription>{inside === 0
          ? "This hides the category from your home page. Its projects and their sharing stay as they are. You can restore the category later."
          : `This hides the category and the ${inside === 1 ? "category" : `${inside} categories`} inside it from your home page. Their projects and their sharing stay as they are. You can restore them together later.`}</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button disabled={pending || disabled} onClick={() => void archive()}>{pending ? "Archiving…" : "Archive category"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function ArchivedDialog({ tree, disabled, onClose, onArchived, onRename, returnFocus }: Pick<Props, "tree" | "disabled" | "onClose" | "onArchived" | "onRename" | "returnFocus">) {
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<ProjectCategory | null>(null)
  const restore = async (category: ProjectCategory) => {
    if (pending || disabled) return
    setPending(category.id)
    setError(null)
    try { await onArchived(category.id, false, tree.comesBackWith(category)) }
    catch (cause) { setError(message(cause)) }
    finally { setPending(null) }
  }
  const archived = tree.restorable.map(category => ({ category, place: placeText(tree.above(category.id)), inside: tree.comesBackWith(category) }))
  return <><Dialog open onOpenChange={open => { if (!open && !pending && !renaming) onClose() }}>
    <DialogContent finalFocus={returnFocus} showCloseButton={false} className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Archived categories</DialogTitle>
        <DialogDescription>Restore a category with its project choices. Restoring does not change project access.</DialogDescription>
      </DialogHeader>
      {archived.length === 0 ? <p>No archived categories.</p> : <ul className="max-h-80 overflow-y-auto divide-y divide-border">
        {archived.map(({ category, place, inside }) => <li key={category.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
          <span className="min-w-0 break-words">{category.name}<span className="text-muted-foreground">{place}{inside > 0 ? ` with ${inside} inside it` : ""}</span></span>
          <span className="flex shrink-0 flex-wrap gap-2">
            <Button variant="ghost" aria-label={`Rename archived category ${category.name}${place}`} disabled={pending !== null || disabled || renaming !== null} onClick={() => setRenaming(category)}>Rename</Button>
            <Button variant="outline" aria-label={`Restore ${category.name}${place}`} disabled={pending !== null || disabled || renaming !== null} onClick={() => void restore(category)}>{pending === category.id ? "Restoring…" : "Restore"}</Button>
          </span>
        </li>)}
      </ul>}
      {error && <p role="alert" className={errorText}>{error}</p>}
      <DialogFooter><Button variant="outline" disabled={pending !== null || renaming !== null} onClick={onClose}>Close</Button></DialogFooter>
    </DialogContent>
  </Dialog>{renaming && <NameDialog category={renaming} disabled={disabled} onClose={() => setRenaming(null)} onSave={name => onRename(renaming.id, name)} />}</>
}

function ProjectCategoriesDialog({ project, tree, disabled, onClose, onProjectCategories, returnFocus }: {
  project: ProjectEntry
} & Pick<Props, "tree" | "disabled" | "onClose" | "onProjectCategories" | "returnFocus">) {
  const active = tree.places.map(place => place.category)
  const [selected, setSelected] = useState(() => new Set(active.filter(category => category.project_ids.includes(project.id)).map(category => category.id)))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (pending || disabled) return
    setPending(true)
    setError(null)
    try { await onProjectCategories(project.id, [...selected].filter(id => active.some(category => category.id === id))); onClose() }
    catch (cause) { setError(message(cause)); setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent finalFocus={returnFocus} showCloseButton={false} className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Categories for {project.title}</DialogTitle>
        <DialogDescription>Choose any categories for your own project list.{tree.places.some(place => place.above.length > 0) ? " A project also counts in the categories those are inside." : ""} Other people’s categories and access stay as they are.</DialogDescription>
      </DialogHeader>
      {active.length === 0 ? <p>Create a category on the home page first.</p> : <fieldset className="max-h-80 overflow-y-auto">
        <legend className="sr-only">Categories</legend>
        {tree.places.map(place => <PlaceChoice key={place.category.id} place={place}>
          <input type="checkbox" checked={selected.has(place.category.id)} disabled={pending || disabled} onChange={event => setSelected(current => {
            const next = new Set(current)
            if (event.target.checked) next.add(place.category.id); else next.delete(place.category.id)
            return next
          })} />
        </PlaceChoice>)}
      </fieldset>}
      {error && <p role="alert" className={errorText}>{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button disabled={pending || disabled || active.length === 0} onClick={() => void save()}>{pending ? "Saving…" : "Save categories"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function AddProjectsDialog({ category, tree, projects, disabled, onClose, onAddProject, returnFocus }: {
  category: ProjectCategory
} & Pick<Props, "tree" | "projects" | "disabled" | "onClose" | "onAddProject" | "returnFocus">) {
  const [selected, setSelected] = useState(() => new Set<string>())
  const [filter, setFilter] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choices = projects.filter(project => !category.project_ids.includes(project.id))
  const visible = choices.filter(project => project.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))
  // A project already in a category inside this one can still be added here. Say which, so nobody adds it twice by mistake.
  const inside = tree.places.filter(place => place.above.some(above => above.id === category.id)).map(place => place.category)
  const holder = (projectId: string) => inside.find(entry => entry.project_ids.includes(projectId))
  const eligible = [...selected].filter(id => choices.some(project => project.id === id))
  const add = async () => {
    if (pending || disabled || eligible.length === 0) return
    setPending(true)
    setError(null)
    const remaining = new Set(eligible)
    try {
      for (const projectId of eligible) {
        await onAddProject(category.id, projectId)
        remaining.delete(projectId)
      }
      onClose()
    } catch (cause) {
      setSelected(remaining)
      setError(`${message(cause)} Projects already added are kept. You can retry the remaining choices.`)
      setPending(false)
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent finalFocus={returnFocus} showCloseButton={false} className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Add projects to {category.name}</DialogTitle>
        <DialogDescription>Choose projects you can access. Adding one only organizes your own project list.</DialogDescription>
      </DialogHeader>
      {choices.length === 0 ? <p>All your projects are already in this category.</p> : <>
        <div className="grid gap-2"><Label htmlFor="category-project-search">Search projects</Label><Input id="category-project-search" type="search" value={filter} disabled={pending} onChange={event => setFilter(event.target.value)} /></div>
        <fieldset className="max-h-80 overflow-y-auto">
          <legend className="sr-only">Projects</legend>
          {visible.map(project => <Label key={project.id} className={choiceRow}>
            <input type="checkbox" checked={selected.has(project.id)} disabled={pending || disabled} onChange={event => setSelected(current => {
              const next = new Set(current)
              if (event.target.checked) next.add(project.id); else next.delete(project.id)
              return next
            })} />
            <span className="min-w-0 break-words">{project.title}{project.archived ? <span className="text-muted-foreground"> (archived)</span> : null}{holder(project.id) ? <span className="text-muted-foreground"> (in {holder(project.id)!.name})</span> : null}</span>
          </Label>)}
        </fieldset>
        {visible.length === 0 && <p role="status">No projects match.</p>}
      </>}
      {error && <p role="alert" className={errorText}>{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button disabled={pending || disabled || eligible.length === 0} onClick={() => void add()}>{pending ? "Adding…" : "Add selected projects"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** Loaded only when a category is managed; browsing the home stays light. */
export default function CategoryDialogs(props: Props) {
  const { dialog, categories, onClose } = props
  if (dialog.kind === "new" && dialog.parentId === null) return <NameDialog disabled={props.disabled} returnFocus={props.returnFocus} onClose={onClose} onSave={name => props.onCreate(name)} />
  if (dialog.kind === "archived") return <ArchivedDialog {...props} />
  if (dialog.kind === "project") return <ProjectCategoriesDialog {...props} project={dialog.project} />
  const id = dialog.kind === "new" ? dialog.parentId : dialog.categoryId
  const category = categories.find(entry => entry.id === id)
  if (!category) return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent finalFocus={props.returnFocus}><DialogHeader><DialogTitle>Category unavailable</DialogTitle><DialogDescription>This category is no longer in your project list.</DialogDescription></DialogHeader><DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter></DialogContent></Dialog>
  if (dialog.kind === "new") return <NameDialog disabled={props.disabled} returnFocus={props.returnFocus} parent={category} onClose={onClose} onSave={name => props.onCreate(name, category)} />
  if (dialog.kind === "move") return <MoveDialog {...props} category={category} />
  if (dialog.kind === "rename") return <NameDialog disabled={props.disabled} returnFocus={props.returnFocus} category={category} onClose={onClose} onSave={name => props.onRename(category.id, name)} />
  if (dialog.kind === "archive") return <ArchiveDialog {...props} category={category} />
  return <AddProjectsDialog {...props} category={category} />
}
