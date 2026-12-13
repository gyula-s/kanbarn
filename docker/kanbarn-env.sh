# Gives a shell this sandbox's settings (the broker, the note on reaching its servers, AWS, Codex's home): herdr-core
# starts terminals with a clean environment. Kanbarn's server writes them, and they're mounted read-only, so nothing
# in the sandbox can change them. Login shells read this from /etc/profile.d; kanbarn-run and kanbarn-cred source it.
if [ -r /etc/kanbarn/session.sh ]; then
  . /etc/kanbarn/session.sh
fi
# The terminal says what it is; one that doesn't still gets colours.
export TERM="${TERM:-xterm-256color}"
