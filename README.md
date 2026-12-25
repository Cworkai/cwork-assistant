# Cora

Cwork's voice assistant for meetings. This first version runs on your computer's microphone: say what you need in Turkish or English, and Cora does it in Linear and answers out loud. She can create issues, find them, and change their assignee, status, title and priority.

```
microphone → "Hey Cora" (on this machine) → Soniox (speech to text) → Claude → Linear
                                                                        ↓
                                            speaker ← Soniox (text to speech)
```

No audio leaves the machine until she's called.

## Setup

You need Node.js 22 or newer and [pnpm](https://pnpm.io/installation).

```sh
pnpm install
cp .env.example .env   # then add your Soniox, Claude and Linear keys
pnpm start
```

Press Enter, wait for the chime, and talk: *"Giriş sayfasındaki hata için bir task aç."* Press Enter again to interrupt her. Use headphones, or she may hear herself.

The terminal shows what she understood and how long each step took.

### Try it with a recording

```sh
afconvert -f WAVE -d LEI16@16000 -c 1 meeting.m4a meeting.wav
pnpm start --wav meeting.wav
```

The recording plays at normal speed, as if it were live. Issues are really created in Linear. Without a wake word model, the whole recording is treated as one request.

### "Hey Cora"

Until her model is trained, Enter stands in for the wake word. Training needs recordings of the people who'll use her:

```sh
pnpm record "Ayşe"                      # guides them through 30 phrases, about 3 minutes
pnpm record "Ayşe" --file memo.m4a      # or use a voice memo they sent
```

For a memo, they say "Hey Cora" about 20 times with a pause of a second or two after each: some fast, some quiet, some from further away. It should contain nothing else. Voice Memos on an iPhone works well.

Recordings are saved in `recordings/` on this computer, which git ignores.

She remembers the conversation until you quit, so "now assign it to Yağız" works.

## Making her faster or more patient

- `src/soniox/stt.ts`: `ENDPOINT_LATENCY_LEVEL` and `MAX_ENDPOINT_DELAY_MS` decide how soon she thinks you're done talking.
- `CORA_EFFORT` and `CORA_MODEL` in `.env` decide how long she thinks.

## Code

| File | What it does |
|---|---|
| `src/cora.ts` | Waking up, listening, interruptions, answering |
| `src/command.ts` | Finds her name in the text, including "Kora" and "Kora'ya" |
| `src/agent.ts` | Claude's instructions and tools. New abilities go here |
| `src/linear.ts` | Linear API |
| `src/soniox/` | Speech to text and text to speech |
| `src/wakeword/` | Wake word detector, from [melina-bot](https://github.com/cozfuttu/melina-bot) |
| `src/audio/` | Microphone, speaker and recordings. Attendee will replace the first two |
| `training/` | Recording people for the "Hey Cora" model |

`pnpm test` runs the tests, and `pnpm typecheck` checks the types. Neither needs keys.

## Next

- [ ] Train "Hey Cora" with the team's recordings
- [ ] Join Google Meet and Teams with Attendee
- [ ] Full meeting transcript and summary
- [ ] Google Drive search
- [ ] Only Cwork participants can give commands
- [ ] Ask before sharing, deleting or sending anything (she can't do any of these yet)
- [ ] Client mode: send internal answers privately (off by default)
- [ ] Zoom
