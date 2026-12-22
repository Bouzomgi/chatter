import { configure } from '@testing-library/react'

// Testing Library waits 1000ms by default for findBy* / waitFor. That is
// tight when the whole suite runs in parallel with coverage on a slow CI
// runner (one test timed out at ~1.02s, then passed on every rerun). A longer
// ceiling costs nothing when things are fast; it only delays reporting a real
// failure.
configure({ asyncUtilTimeout: 5000 })
