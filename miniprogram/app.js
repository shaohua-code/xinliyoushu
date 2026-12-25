const backend = require('./lib/backend')

App({
  onLaunch() {
    try {
      backend.initialize()
    } catch (error) {
      // Pages also receive the error and offer their normal retry action.
      console.error('xinli initialization failed', error.message)
    }
  },
})
