import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// No dev-server proxy: the API is reached at the client's own /api path via CloudFront.
export default defineConfig({
  plugins: [react()],
})
