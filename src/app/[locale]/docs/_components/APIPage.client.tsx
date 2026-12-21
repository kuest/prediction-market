'use client'

import { createOpenAPIPage } from 'fumadocs-openapi/ui'

import { OpenAPIPlaygroundResult } from '@/app/[locale]/docs/_components/OpenAPIPlaygroundResult'
import { preparePlaygroundRequest } from '@/lib/openapi-playground-request'

export default createOpenAPIPage({
  playground: {
    fetchOptions: { onRequestInit: preparePlaygroundRequest },
    components: {
      ResultDisplay: OpenAPIPlaygroundResult,
    },
  },
})
