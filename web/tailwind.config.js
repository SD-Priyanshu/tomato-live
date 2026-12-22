/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        tomato: {
          50: "#fff2ed",
          100: "#ffe3d8",
          500: "#ec4b32",
          600: "#d93d27",
          700: "#b82d1d"
        },
        ink: "#211d1a"
      },
      boxShadow: {
        soft: "0 18px 50px rgba(48, 34, 24, 0.07)"
      }
    }
  },
  plugins: []
};
