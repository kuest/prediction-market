import type { KnipConfig } from 'knip'

const config: KnipConfig = {
  ignore: ['docs.config.ts', 'docs/**', 'scripts/**', 'src/lib/db/schema/**', 'src/components/ui/**'],
  ignoreDependencies: ['eslint-plugin-react-you-might-not-need-an-effect'],
}

export default config
