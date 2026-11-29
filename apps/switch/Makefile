ifeq ($(strip $(DEVKITPRO)),)
$(error "Please set DEVKITPRO in your environment. export DEVKITPRO=/opt/devkitpro")
endif

TOPDIR ?= $(CURDIR)
include $(DEVKITPRO)/libnx/switch_rules

TARGET		:= galgame-cloud-sync
BUILD		:= build
SOURCES		:= src src/core src/platform src/ui
INCLUDES	:= src

APP_TITLE	:= Galgame Cloud Sync
APP_AUTHOR	:= galgame-savedata-cloud-sync
APP_VERSION	:= 1.0.0

# Switch 包装器固定 portlibs 元数据目录，并包含静态库的传递依赖。
PKG_CONFIG	:= $(DEVKITPRO)/portlibs/switch/bin/aarch64-none-elf-pkg-config
PORTLIBS_PACKAGES := SDL2_ttf sdl2 libcurl
PORTLIBS_READY	:= $(shell "$(PKG_CONFIG)" --exists $(PORTLIBS_PACKAGES) && echo yes)
ifneq ($(PORTLIBS_READY),yes)
$(error "Switch portlibs metadata is unavailable; install switch-pkg-config, switch-sdl2_ttf, switch-sdl2 and switch-curl")
endif
PORTLIBS_CFLAGS	:= $(shell "$(PKG_CONFIG)" --cflags $(PORTLIBS_PACKAGES))
PORTLIBS_LIBS	:= $(shell "$(PKG_CONFIG)" --libs $(PORTLIBS_PACKAGES))

ARCH		:= -march=armv8-a+crc+crypto -mtune=cortex-a57 -mtp=soft -fPIC -ftls-model=local-exec
CFLAGS		:= -g -Wall -Wextra -O2 -ffunction-sections $(ARCH) $(DEFINES)
CFLAGS		+= $(INCLUDE) -D__SWITCH__ $(PORTLIBS_CFLAGS)
CXXFLAGS	:= $(CFLAGS) -std=gnu++17
ASFLAGS		:= -g $(ARCH)
LDFLAGS		:= -specs=$(DEVKITPRO)/libnx/switch.specs -g $(ARCH) -Wl,-Map,$(notdir $*.map)

LIBS		:= $(PORTLIBS_LIBS) -lnx
LIBDIRS		:= $(PORTLIBS) $(LIBNX)

ifneq ($(BUILD),$(notdir $(CURDIR)))

export OUTPUT	:= $(CURDIR)/$(TARGET)
export TOPDIR	:= $(CURDIR)
export VPATH	:= $(foreach dir,$(SOURCES),$(CURDIR)/$(dir))
export DEPSDIR	:= $(CURDIR)/$(BUILD)

CFILES		:= $(foreach dir,$(SOURCES),$(notdir $(wildcard $(dir)/*.c)))
CPPFILES	:= $(foreach dir,$(SOURCES),$(notdir $(wildcard $(dir)/*.cpp)))
SFILES		:= $(foreach dir,$(SOURCES),$(notdir $(wildcard $(dir)/*.s)))

export LD	:= $(CXX)
export OFILES_SRC := $(CPPFILES:.cpp=.o) $(CFILES:.c=.o) $(SFILES:.s=.o)
export OFILES	:= $(OFILES_SRC)
export HFILES	:= $(foreach dir,$(SOURCES),$(wildcard $(dir)/*.h $(dir)/*.hpp))
export INCLUDE	:= $(foreach dir,$(INCLUDES),-I$(CURDIR)/$(dir)) \
		   $(foreach dir,$(LIBDIRS),-I$(dir)/include) \
		   -I$(CURDIR)/$(BUILD)
export LIBPATHS	:= $(foreach dir,$(LIBDIRS),-L$(dir)/lib)

.PHONY: $(BUILD) clean all

all: $(BUILD)

$(BUILD):
	@[ -d $@ ] || mkdir -p $@
	@$(MAKE) --no-print-directory -C $(BUILD) -f $(CURDIR)/Makefile

clean:
	@echo clean ...
	@rm -fr $(BUILD) $(TARGET).nro $(TARGET).nacp $(TARGET).elf $(TARGET).map

else

DEPENDS := $(OFILES:.o=.d)

$(OUTPUT).nro: $(OUTPUT).elf $(OUTPUT).nacp
$(OUTPUT).elf: $(OFILES)

-include $(DEPENDS)

endif
