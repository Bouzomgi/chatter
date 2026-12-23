import { configure } from '@testing-library/react'

// Testing Library's 1000ms default for findBy*/waitFor is too tight on a slow CI
// runner with coverage on (a test timed out at ~1.02s, then passed on rerun).
configure({ asyncUtilTimeout: 5000 })
