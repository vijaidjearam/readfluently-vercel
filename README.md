# ReadFluently 🦉
### Interactive Reading Speed Trainer & Fluency App for Children
#### *Disponible en Français 🇫🇷 et en Anglais 🇬🇧*

**ReadFluently** is an interactive web application designed with the help of Google Gemini to help children build reading confidence, improve reading speed (WPM / MPM), and develop reading comprehension through real-time speech recognition, playful visual pacing, and engaging feedback.

---

## 🌟 What's New: Bilingual & Advanced TTS Voice Controls

### 🌐 Bilingual Support (English 🇬🇧 & French 🇫🇷)
- **1-Click Language Switcher**: A dedicated button in the header toggles the entire application between English and French instantly without reloading.
- **Bilingual Interface**: Tabs, buttons, accessibility tools, speedometer gauges, trophies, and profile settings are translated.
- **Curated French Story Library**:
  - *Pip le Renard et la Lune* (Niveau 1, CP - CE1)
  - *Le Brave Petit Astronaute* (Niveau 2, CE1 - CE2)
  - *Le Mystère de l'Arbre Chuchoteur* (Niveau 2, CE2 - CM1)
  - *Kira et le Récif Secret* (Niveau 3, CM1 - CM2)
- **Bilingual Speech Recognition (STT)**:
  - Automatically switches recognition models between `en-US` and `fr-FR`.
  - Normalizes accents and French elisions (`l'`, `d'`, `c'`, `qu'`) for accurate phonetic matching.

### 🗣️ Multilingual Text-to-Speech (TTS) & Voice Customization
- **French & English Audio**: Text-to-Speech narration and word pronunciation work in both French and English.
- **Voice Gender Selection**:
  - 👨 **Male voices** (e.g., Paul, Henri, David, George, Thomas...)
  - 👩 **Female voices** (e.g., Julie, Hortense, Denise, Samantha, Zira...)
  - 👤 **All System Voices**: Choose any voice installed in your operating system or browser.
- **🔊 Test Voice Button**: Test your chosen voice with a single click (*"Hello! I am ready to read stories with you today!"* or *"Bonjour ! Je suis prêt à lire des histoires avec toi aujourd'hui !"*).
- **Interactive Tap-to-Pronounce**: Children can tap any word in the text to hear it spoken in the selected voice and language before reading it aloud.

---

## 🚀 Key Features

### 1. 🎙️ Real-Time Speech Recognition & Word Highlighting
- **Primary**: Local/Cloud **Vosk** streaming WebSocket server (`server.py`) for low-latency (~100–250 ms) word-by-word highlighting with story-constrained grammar.
- **Fallback**: Browser **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`).
- Listens to the child reading aloud through their microphone.
- **Word Highlighting in Real-Time**:
  - **Spoken words**: Highlighted in soft pastel green (`.word-spoken`).
  - **Active word**: Pulsing golden focus indicator (`.word-current`) guiding the child's eyes.
  - **Upcoming words**: High-legibility text (`.word-upcoming`).
- **Auto-scroll**: Automatically keeps the current reading line centered in the viewport.

### 2. ⚡ Live Reading Speed (WPM / MPM) & Speed Tiers
- Displayed prominently below the reading area while the child speaks.
- Dynamically calculated:
  $$\text{WPM} = \text{round}\left( \frac{\text{Words Spoken}}{\text{Active Reading Minutes}} \right)$$
- Pauses the timer during silence so idle pauses do not unfairly penalize reading speed.
- Cheerful Speed Tiers:
  - 🐢 **Steady Turtle / Tortue tranquille** (< 55 WPM)
  - 🐰 **Fast Bunny / Lapin rapide** (55 - 74 WPM)
  - 🐆 **Speedy Cheetah / Guépard agile** (75 - 89 WPM)
  - 🚀 **Rocket Reader / Lecteur fusée** (90+ WPM)

### 3. 📄 Multiple Reading Input Modes
- **📚 Curated Story Library**: Grade-appropriate stories in English and French with curated comprehension questions.
- **📄 Paste Custom Text**: Paste any book excerpt, homework story, or poem.
- **📑 Upload PDF Documents**: Client-side PDF text extraction using Mozilla's **PDF.js** (works 100% in-browser, no external database or server needed). Also accepts `.txt` files.

### 4. 🧠 Reading Comprehension Check
- 3 quick, fun multiple-choice questions right after finishing a story.
- Available in both French and English.
- Dynamically generates questions for custom pasted text and uploaded PDFs.
- Calculates **Comprehension Score %** alongside reading speed to encourage deep understanding.

### 5. 📁 100% Text File Profile Storage (No Database!)
- **No database required**: All profiles and session records are stored directly in clean, formatted `.txt` files.
- **Human-Readable & Printable**: Parents and teachers can open any profile `.txt` file in Windows Notepad, print it, or email it.
- **Embedded Application Payload**: Contains machine-parseable data blocks for instant, lossless 1-click importing on any device.

### 6. ♿ Accessibility & Child-Friendly Design
- **Dyslexia-Friendly Mode**: High-legibility typography, relaxed letter-spacing, and warm non-glare background tint.
- **Font Size Adjuster**: Small, Normal, Large (A+), and Extra Large (A++).
- **Reading Ruler Guide 📏**: Optional focus ruler following the mouse/current line.
- **Synthesized Audio Effects**: Joyful chimes, success dings, and victory fanfare generated purely via Web Audio API.

---

## 🚀 How to Run Locally

### Option 1: One-Click Launcher
- **Windows:** Double-click `start.bat` (installs dependencies, downloads Vosk EN/FR models if missing, and starts `server.py`).
- **macOS / Linux:** Run `./start.sh`.

### Option 2: Manual Python Setup
```bash
python -m pip install -r requirements.txt
python server.py
```
Then open **`http://localhost:8080`** in Chrome or Edge (the WebSocket server runs on `ws://localhost:8765`).

---

## 🌐 Deploying Online (Free)

Because `server.py` runs a persistent **WebSocket** server with in-memory **Vosk** models, it uses a split deployment:
- **Backend (Render — Free Web Service):** Uses `Dockerfile` to install `requirements.txt`, download the Vosk EN/FR models, and run `server.py` on `$PORT`.
- **Frontend (Vercel — Free Static Site):** Uses `vercel.json` (`@vercel/static`) and `.vercelignore` to serve only `index.html`, `css/`, `js/`, and `data/`.

### Step-by-Step Deployment
1. **Push to GitHub:**
   ```bash
   git add .
   git commit -m "Prepare for Render and Vercel deployment"
   git push
   ```
2. **Deploy Backend on Render:**
   - Go to [Render](https://render.com) → **New +** → **Web Service** → connect your GitHub repo.
   - Set **Language / Runtime** to **Docker** and **Instance Type** to **Free**.
   - Click **Create Web Service** and copy your live URL (e.g. `https://readfluently-ws.onrender.com`).
3. **Connect Frontend to Backend:**
   - In `js/speech.js`, replace `wss://YOUR-BACKEND-URL.onrender.com` with `wss://<your-render-url>`.
   - Commit and push the change to GitHub.
4. **Deploy Frontend on Vercel:**
   - Go to [Vercel](https://vercel.com) → **Add New...** → **Project** → import your GitHub repo.
   - `vercel.json` and `.vercelignore` automatically configure a static build (bypassing Vercel's Python builder).
   - Click **Deploy**.
5. **Test Live:**
   - Open your `https://...vercel.app` URL in Chrome/Edge and allow microphone access.
   - *Note:* Render's free tier sleeps after 15 minutes of inactivity, so the first connection after a pause may take ~30–50 seconds to wake up.
