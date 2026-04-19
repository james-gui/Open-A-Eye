# Translation Backend

This repo now includes a tiny local translation backend for the Spectacles Lens using Gemini.

## What it does

- accepts `POST /translate`
- receives Lens transcript text plus `sourceLanguage` and `targetLanguage`
- calls the Gemini API
- returns:

```json
{
  "translatedText": "Hola"
}
```

## Start it

PowerShell:

```powershell
$env:GEMINI_API_KEY="your_api_key_here"
npm.cmd run translate-server
```

Optional:

```powershell
$env:GEMINI_MODEL="gemini-2.5-flash"
$env:PORT="8787"
```

## Local test

```powershell
Invoke-RestMethod `
  -Method POST `
  -Uri http://localhost:8787/translate `
  -ContentType "application/json" `
  -Body '{"text":"Hello","sourceLanguage":"en","targetLanguage":"es","isFinal":true}'
```

## Lens Studio value

Spectacles cannot use `http://localhost:8787/translate` directly unless the device can reach your machine through an HTTPS tunnel.

So your `translationUrl` should usually be a public HTTPS tunnel URL such as:

```text
https://your-tunnel.example.com/translate
```

Common ways to expose the local server:

- `cloudflared tunnel --url http://localhost:8787`
- `ngrok http 8787`

Then paste the generated HTTPS `/translate` URL into the Lens script's `translationUrl` field.
