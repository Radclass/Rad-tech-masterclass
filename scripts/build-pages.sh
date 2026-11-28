#!/bin/sh
set -eu
mkdir -p dist
cp index.html instructor.html launch-progress.js professional.js instructor-professional.js _headers dist/
if [ -f icon.png ]; then cp icon.png dist/; fi
