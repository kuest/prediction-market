import { parseSync } from '@swc/core'
import { unstable_extractMessages } from 'next-intl/extractor'
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative } from 'node:path'

const SOURCE_FILE = /\.[cm]?[jt]sx?$/
const ADMIN_ROOT = 'src/app/[locale]/admin/'

async function readSourcePaths(directory: string, pattern = SOURCE_FILE): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const paths = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name)
      return entry.isDirectory() ? readSourcePaths(path, pattern) : pattern.test(path) ? [path] : []
    }),
  )
  return paths.flat()
}

export async function collectAdminOnlyMessageIds(root = process.cwd()): Promise<string[]> {
  const sourcePaths = await readSourcePaths(join(root, 'src'))
  const mdxPaths = await readSourcePaths(join(root, 'docs'), /\.mdx$/)
  for (const path of mdxPaths) {
    if ((await readFile(path, 'utf8')).includes('/admin/')) {
      return []
    }
  }
  const sources = new Map(
    await Promise.all(sourcePaths.map(async (path) => [path, await readFile(path, 'utf8')] as const)),
  )
  function sourcePath(path: string) {
    return relative(root, path).replaceAll('\\', '/')
  }
  function isAdmin(path: string) {
    return sourcePath(path).startsWith(ADMIN_ROOT)
  }
  const publicPaths = new Set(sourcePaths.filter((path) => !isAdmin(path)))
  for (const path of publicPaths) {
    const source = sources.get(path)!
    const ast = parseSync(source, { syntax: 'typescript', tsx: !/\.[cm]?ts$/.test(path), decorators: true })
    const imports = new Set<string>()
    let unresolvedDynamicImport = false

    function visit(node: unknown) {
      if (!node || typeof node !== 'object') {
        return
      }
      const value = node as Record<string, any>
      if (
        ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(value.type) &&
        typeof value.source?.value === 'string'
      ) {
        imports.add(value.source.value)
      }
      if (
        value.type === 'CallExpression' &&
        (value.callee?.type === 'Import' || (value.callee?.type === 'Identifier' && value.callee?.value === 'require'))
      ) {
        const argument = value.arguments?.[0]?.expression
        if (argument?.type === 'StringLiteral') {
          imports.add(argument.value)
        } else if (!(
          sourcePath(path) === 'src/i18n/request.ts' &&
          argument?.type === 'TemplateLiteral' &&
          argument.quasis?.[0]?.raw === './messages/' &&
          argument.quasis?.[1]?.raw === '.json' &&
          argument.expressions?.length === 1 &&
          argument.expressions[0]?.value === 'requested'
        )) {
          unresolvedDynamicImport = true
        }
      }
      for (const child of Object.values(value)) {
        visit(child)
      }
    }

    visit(ast)
    if (unresolvedDynamicImport) {
      return []
    }

    for (const specifier of imports) {
      const base = specifier.startsWith('@/')
        ? join(root, 'src', specifier.slice(2))
        : specifier.startsWith('.')
          ? join(dirname(path), specifier)
          : null
      if (!base) {
        continue
      }
      const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']
      const candidates = [
        base,
        ...extensions.flatMap((extension) => [
          base + extension,
          join(base, 'index' + extension),
          extname(base) === '.js' ? base.slice(0, -3) + extension : '',
        ]),
      ]
      const target = candidates.find((candidate) => sources.has(candidate))
      if (target) {
        publicPaths.add(target)
      } else if (isAdmin(base)) {
        return []
      }
    }
  }

  const temporary = await mkdtemp(join(tmpdir(), 'kuest-intl-'))
  try {
    async function extract(paths: Iterable<string>, name: string) {
      const sourceRoot = join(temporary, name, 'source')
      const catalogRoot = join(temporary, name, 'catalog')
      await mkdir(sourceRoot, { recursive: true })
      await mkdir(catalogRoot, { recursive: true })
      for (const path of paths) {
        const source = sources.get(path)!
        if (!source.includes('useExtracted') && !source.includes('getExtracted')) {
          continue
        }
        const target = join(sourceRoot, relative(root, path))
        await mkdir(dirname(target), { recursive: true })
        await cp(path, target)
      }
      await unstable_extractMessages({
        srcPath: relative(process.cwd(), sourceRoot),
        messages: {
          path: relative(process.cwd(), catalogRoot),
          format: 'json',
          locales: ['en'],
          sourceLocale: 'en',
        },
      })
      return new Set(Object.keys(JSON.parse(await readFile(join(catalogRoot, 'en.json'), 'utf8'))))
    }

    const adminIds = await extract(sourcePaths.filter(isAdmin), 'admin')
    const publicIds = await extract(publicPaths, 'public')
    return [...adminIds].filter((id) => !publicIds.has(id)).sort()
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
