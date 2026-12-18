import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Port 5174 is in the backend's ALLOWED_ORIGINS (siso-backend/cloudflare.config.ts).
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, strictPort: true },
  preview: { port: 5174, strictPort: true },
});
