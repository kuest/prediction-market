import { io } from 'next/cache'

import { resolvePublicShellPrerenderMode } from '@/lib/public-shell-env'

export function shouldPrerenderPublicShell() {
  const artifactMode = process.env.KUEST_ARTIFACT_PRERENDER_PUBLIC_SHELL
  return artifactMode === 'true' || artifactMode === 'false'
    ? artifactMode === 'true'
    : resolvePublicShellPrerenderMode(process.env)
}

export async function deferPublicShellPrerenderIfNeeded() {
  if (shouldPrerenderPublicShell()) {
    return
  }

  await io()
}
