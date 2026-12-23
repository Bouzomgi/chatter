import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// No dev-server proxy: the backend is Lambda behind API Gateway, reached in
// production at the client's own /api path via CloudFront.
export default defineConfig({
  plugins: [react()],
})
