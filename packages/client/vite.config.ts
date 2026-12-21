import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// No dev-server proxy yet — the backend is Lambda behind API Gateway, reached
// in production at the client's own /api and /ws paths via CloudFront.
export default defineConfig({
  plugins: [react()],
})
