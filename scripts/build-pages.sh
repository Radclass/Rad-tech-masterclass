#!/bin/sh
set -eu
mkdir -p dist
cp index.html instructor.html student.js professional.js instructor-professional.js _headers dist/
if [ -f icon.png ]; then cp icon.png dist/; fi
