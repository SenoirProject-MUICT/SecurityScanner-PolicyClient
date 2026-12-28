import { compareNames } from '../format/index.ts'
import type { ChangedFile } from './types'

export type FileTreeFolderNode = {
  kind: 'folder'
  name: string
  path: string
  children: FileTreeNode[]
  fileCount: number
  additions: number
  deletions: number
}

export type FileTreeFileNode = {
  kind: 'file'
  name: string
  path: string
  file: ChangedFile
}

export type FileTreeNode = FileTreeFolderNode | FileTreeFileNode

type MutableFolder = {
  name: string
  path: string
  folders: Map<string, MutableFolder>
  files: FileTreeFileNode[]
  fileCount: number
  additions: number
  deletions: number
}

function sortFolder(folder: MutableFolder): FileTreeNode[] {
  const folderNodes: FileTreeFolderNode[] = [...folder.folders.values()]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((child) => ({
      kind: 'folder',
      name: child.name,
      path: child.path,
      children: sortFolder(child),
      fileCount: child.fileCount,
      additions: child.additions,
      deletions: child.deletions,
    }))
  const fileNodes = [...folder.files].sort((a, b) => compareNames(a.name, b.name))
  return [...folderNodes, ...fileNodes]
}

/** Builds a sorted hierarchical tree from flat changed file paths. */
export function buildFileTree(files: ChangedFile[]): FileTreeNode[] {
  const root: MutableFolder = {
    name: '',
    path: '',
    folders: new Map(),
    files: [],
    fileCount: 0,
    additions: 0,
    deletions: 0,
  }

  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean)
    const fileName = parts.pop() ?? file.path
    let current = root
    current.fileCount += 1
    current.additions += file.additions
    current.deletions += file.deletions

    let folderPath = ''
    for (const part of parts) {
      folderPath = folderPath ? `${folderPath}/${part}` : part
      let next = current.folders.get(part)
      if (!next) {
        next = {
          name: part,
          path: folderPath,
          folders: new Map(),
          files: [],
          fileCount: 0,
          additions: 0,
          deletions: 0,
        }
        current.folders.set(part, next)
      }
      next.fileCount += 1
      next.additions += file.additions
      next.deletions += file.deletions
      current = next
    }

    current.files.push({
      kind: 'file',
      name: fileName,
      path: file.path,
      file,
    })
  }

  return sortFolder(root)
}

/** Collects every folder path so the tree can start expanded by default. */
export function collectFolderPaths(nodes: FileTreeNode[]): Set<string> {
  const paths = new Set<string>()
  const visit = (items: FileTreeNode[]) => {
    for (const item of items) {
      if (item.kind === 'folder') {
        paths.add(item.path)
        visit(item.children)
      }
    }
  }
  visit(nodes)
  return paths
}
