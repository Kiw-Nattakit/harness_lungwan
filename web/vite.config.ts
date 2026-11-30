import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Dev only: the terminal WS and API go to the local server.
      "/api": { target: "http://localhost:2001", ws: true },
    },
  },
});
