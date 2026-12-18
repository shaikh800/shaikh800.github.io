// From this directory run npx tailwindcss@3.4.17 -o routine.css --minify
module.exports = {
  content: ['./index.html'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Hind Siliguri', 'system-ui', '-apple-system', 'sans-serif'],
        bangla: ['Hind Siliguri', 'Inter', 'system-ui', 'sans-serif'],
      },
      colors: {
        wa: { bg:'#0b141a', bubble:'#1f2c34', header:'#202c33', green:'#25d366', greenDark:'#00a884', text:'#e9edef', muted:'#8696a0', link:'#53bdeb' }
      }
    }
  }
};
