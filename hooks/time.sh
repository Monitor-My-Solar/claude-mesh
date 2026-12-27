#!/bin/sh
# Tells an agent what time it is: with each prompt, and during long work at most
# every ten minutes. Plain shell, because it runs after every tool call.
# usage: time.sh <folder for its notes> <hook event>
export LC_ALL=C      # a character cut in half must not upset tr or sed
dir=$1 event=$2
in=$(head -c 4000; cat >/dev/null)
case $in in *'"agent_id"'*) exit 0;; esac
sid=$(printf '%s' "$in" | tr '\n' ' ' | sed -n 's/^[^}]*"session_id" *: *"\([A-Za-z0-9_-]*\)".*/\1/p')
[ -n "$sid" ] || exit 0
note=$dir/$sid
if [ "$event" = PostToolUse ] && [ -n "$(find "$note" -mmin -10 2>/dev/null)" ]; then exit 0; fi
now=$(date +%s)
last=$(cat "$note" 2>/dev/null)
if [ -z "$last" ]; then mkdir -p "$dir" && find "$dir" -type f -mtime +7 -exec rm -f {} + 2>/dev/null; fi
echo "$now" > "$note" 2>/dev/null || exit 0
say="Current time: $(LC_ALL=C date '+%A %-d %B %Y, %H:%M %Z')."
case $last in ''|*[!0-9]*) ;; *)
  m=$(( (now - last) / 60 ))
  if [ $m -ge 1440 ]; then t="$((m / 1440)) d $((m % 1440 / 60)) h"; elif [ $m -ge 60 ]; then t="$((m / 60)) h $((m % 60)) min"; else t="$m min"; fi
  [ $m -ge 5 ] && say="$say $t since you were last told the time.";;
esac
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$event" "$say"
