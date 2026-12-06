# Portfolio Website

Welcome to my portfolio website! This is where I showcase my skills, projects, and experiences in software development, data science, and related fields. The website is designed with an interactive layout to make it easy for visitors to explore my work and get in touch for potential collaborations.

[View the website here](https://gprabhanjana.netlify.app/)

The background is a Three.js scene: a low-poly bunny that assembles from scattered pieces as you scroll and reacts to the cursor, with a glowing point-cloud brain inside it.

## Setup Instructions

To get the website running locally (requires Node.js 18+):

```
git clone https://github.com/GPrabhanjana/Portfolio-Website.git
cd Portfolio-Website
npm install
npm run dev
```

To build and preview the production version:

```
npm run build
npm run serve
```

## Project Structure

```
index.html      page layout, styles and UI scripts
main.js         Three.js scene (bunny, brain, text, post-processing)
sound.js        interaction sounds (Web Audio API), muted until toggled
public/         static files copied as-is: 3D models, 3D text font, sounds, portrait, resume
netlify.toml    Netlify build settings
```

## Sound credits

Interaction sounds (off by default) are in `public/sounds/`:

- Clicks and menu sounds: [Kenney](https://kenney.nl) Interface Sounds (CC0)
- Fast whoosh and brain hum: [Mixkit](https://mixkit.co) ("Fast small sweep transition", "Technological futuristic hum"), under the Mixkit License

## Deployment

The site deploys to Netlify automatically on every push to `main`. Netlify runs `npm run build` and publishes the `dist/` folder, as configured in `netlify.toml`.
