Component({
  properties: {
    text: { type: String, value: '' },
  },

  data: {
    expanded: false,
    hasOverflow: false,
    measuring: false,
  },

  observers: {
    text(text) {
      if (!this.readyToMeasure || text === this.measuredText) return
      this.measureOverflow(true)
    },
  },

  lifetimes: {
    ready() {
      this.readyToMeasure = true
      this.measureOverflow()
    },
    detached() {
      this.readyToMeasure = false
    },
  },

  pageLifetimes: {
    resize() {
      this.measureOverflow()
    },
  },

  methods: {
    measureOverflow(reset = false) {
      if (!this.readyToMeasure) return
      this.measuredText = this.data.text
      const measurement = {}
      this.measurement = measurement
      const isCurrent = () => this.readyToMeasure && this.measurement === measurement
      const state = reset ? { expanded: false, hasOverflow: false } : {}
      this.setData({ ...state, measuring: true }, () => {
        if (!isCurrent()) return
        const query = this.createSelectorQuery()
        query.select('#measure-full').boundingClientRect()
        query.select('#measure-clamped').boundingClientRect()
        query.exec(([full, clamped] = []) => {
          if (!isCurrent()) return
          const hasOverflow = !!(full && clamped && full.width && full.height > clamped.height + 1)
          this.setData({ measuring: false, hasOverflow, expanded: hasOverflow && this.data.expanded })
        })
      })
    },

    toggle() {
      if (this.data.hasOverflow) this.setData({ expanded: !this.data.expanded })
    },
  },
})
