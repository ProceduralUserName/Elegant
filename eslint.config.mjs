// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'

export default withNuxt({
  // negotiator/ is a separate Node service with its own tsconfig and tests
  ignores: ['negotiator/**']
})
