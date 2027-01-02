// The C interface of schild-core (core/src/ffi.rs), used by the Mac app.
#ifndef SCHILD_H
#define SCHILD_H

#include <stdint.h>

typedef struct SchildEngine SchildEngine;

// Bits of `groups`, in the order of GROUPS in core/src/lib.rs.
enum {
  SCHILD_NAMES = 1 << 0,
  SCHILD_CONTACT = 1 << 1,
  SCHILD_ADDRESSES = 1 << 2,
  SCHILD_NUMBERS = 1 << 3,
  SCHILD_COMPANIES = 1 << 4,
  SCHILD_PLACES = 1 << 5,
};

// Creates an engine. `model_dir` holds the files written by tools/assets, `runtime` is the ONNX Runtime library.
// Nothing is loaded until the first schild_hide. Returns NULL if a path is not UTF-8.
SchildEngine *schild_engine_new(const char *model_dir, const char *runtime);
void schild_engine_free(SchildEngine *engine);

// Hides personal data in `text` (UTF-8). Returns JSON, to be freed with schild_string_free:
//   {"ok":true,"text":"…","total":3,"counts":{"names":2,"contact":1,…}}
//   {"ok":false,"error":"too_long"|"model","message":"…"}
// May be called from any thread; calls run one at a time.
char *schild_hide(const SchildEngine *engine, const char *text, uint32_t groups);

// Frees the model's memory (about 150 MB). The next schild_hide loads it again in about 0.2 s.
void schild_unload(const SchildEngine *engine);

void schild_string_free(char *s);

// ---- The free monthly allowance and the BetterPrivacy account ----
// Every function returns a string to be freed with schild_string_free. `state` is JSON the app keeps in its
// ordinary settings ("" at first start); `credentials` is JSON the app keeps in the Keychain.

// {"gate":"paid"|"free"|"limit","left":97,"used":3,"free":100,"plan":"","stale":false}
// With "limit" the app does not hide anything and asks the person to connect an account. `stale` says it is time
// to call schild_account_check.
char *schild_account_status(const char *state);

// Counts one use (a text in which something was hidden) and returns the new state.
char *schild_account_count(const char *state);

// Opens BetterPrivacy's sign-in page in the browser and waits up to five minutes for the person to allow the app.
// Blocks: call it off the main thread. `app` is the name shown on the sign-in page.
//   {"ok":true,"credentials":"…"}   {"ok":false,"error":"cancelled"|"offline"|"rejected"|"unexpected","message":"…"}
char *schild_account_sign_in(const char *app);

// Asks BetterPrivacy for the account's plan (blocks up to 15 s). An API key is passed as {"api_key":"…"}.
//   {"ok":true|false,"error":"…","message":"…","state":"…","credentials":"…"}
// Store both strings again. With the error "rejected" the app forgets the credentials.
char *schild_account_check(const char *credentials, const char *state);

// ---- "Check for updates" ----
// Asks GitHub for the newest release (blocks up to 15 s; call it off the main thread). Nothing is downloaded.
//   {"ok":true,"current":"0.1.1","latest":"0.1.2","newer":true,"url":"…"}
//   {"ok":false,"error":"offline"|"unexpected","message":"…","current":"0.1.1","url":"…"}
char *schild_update_check(void);

#endif
