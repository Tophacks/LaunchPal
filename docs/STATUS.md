# Status (one line per owner; update yours on every commit)

- fe: Founder screen /founder + Python demo guide added; waiting on vision to accept guideText (2-line change, see 20261122-1445 note).
- vision (Nate): NVIDIA Nemotron provider implemented on branch claude/launchpal-vision-backend-6de3fn (default; OpenAI optional via INFERENCE_PROVIDER=openai); backup branch backup/pre-nvidia. 49 mock tests pass; live NVIDIA TEXT verified, live IMAGE inference NOT verified (NVIDIA hosted image calls failing upstream). Not merged to main. Set NVIDIA_API_KEY on Render before any merge.
- voice (Alisa): `feat/voice`: VoiceSession runs an ElevenLabs agent (WebRTC): `inspect_screen` client tool, step events spoken in sync with the ring, agent config in `voice/`. Unit-tested with a fake session only; not yet run against ElevenLabs (API key is `placeholder`) or inside Wasp. Next: real key, `node voice/setup-agent.mjs`, live pass, prompt tuning.
