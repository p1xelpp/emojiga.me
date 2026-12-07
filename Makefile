CC ?= cc
CFLAGS ?= -O2 -Wall -Wextra -std=c11
RAYLIB_CFLAGS := $(shell pkg-config --cflags raylib 2>/dev/null)
RAYLIB_LIBS := $(shell pkg-config --libs raylib 2>/dev/null || echo -lraylib -lm -ldl -lpthread -lGL -lX11)

emoji-game: main.c
	$(CC) $(CFLAGS) $(RAYLIB_CFLAGS) main.c -o emoji-game $(RAYLIB_LIBS) -lm

run: emoji-game
	./emoji-game

clean:
	rm -f emoji-game

.PHONY: run clean
