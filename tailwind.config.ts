import type { Config } from "tailwindcss";

export default {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      keyframes: {
        blob: {
          '0%, 100%': { transform: 'translate3d(0, 0, 0) scale(1)' },
          '33%': { transform: 'translate3d(40px, -50px, 0) scale(1.08)' },
          '66%': { transform: 'translate3d(-30px, 30px, 0) scale(0.94)' },
        },
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(14px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        shake: {
          '0%, 100%': { transform: 'translateX(0)' },
          '20%, 60%': { transform: 'translateX(-6px)' },
          '40%, 80%': { transform: 'translateX(6px)' },
        },
      },
      animation: {
        blob: 'blob 22s ease-in-out infinite',
        'fade-up': 'fade-up 0.8s cubic-bezier(0.22, 1, 0.36, 1) both',
        shake: 'shake 0.4s ease-in-out',
      },
      colors: {
        pup: {
          50: "#fef2f2",
          100: "#fde2e4",
          200: "#f9bfc4",
          300: "#f08a97",
          400: "#e05968",
          500: "#cc2936",
          600: "#a81a27",
          700: "#7A0010",
          800: "#61000e",
          900: "#4b000b",
          950: "#250307",
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
