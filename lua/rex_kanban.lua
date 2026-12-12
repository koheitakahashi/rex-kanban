-- rex-kanban: Session-scoped Tab Kanban board & Sidebar for Rex (1 Project = 1 Session)
-- Compatible with Rex 1.0.x Lua configuration API

local M = {}

local BOARD_LABEL = "rex-kanban"
local SIDEBAR_LABEL = "rex-kanban-sidebar"

local DEFAULT_OPTS = {
  bin = "rex-kanban",
  key = "ctrl+alt+cmd+k",
  split_key = "ctrl+alt+cmd+shift+k",
  sidebar_key = "ctrl+alt+cmd+s",
  mode = "float", -- "float" | "split" | "tab"
  direction = "horizontal", -- "horizontal" | "vertical"
  side = "after", -- "before" | "after"
  ratio = 0.55,
  sidebar_side = "before", -- "before" (left) | "after" (right)
  sidebar_ratio = 0.16,
  sticky_sidebar = false, -- when false, sidebar stays parked in its tab (no reflow); cmd+e s jumps back to it from other tabs
  bounds = { 0.03, 0.04, 0.94, 0.92 },
  theme = "dark", -- "dark" | "light"
  auto_delete = nil, -- nil (use saved state) | "off" | "on_done" | "on_exit"
  delay = nil, -- countdown seconds
  hide_idle = nil, -- nil | true | false
  close_on_jump = false,
}

local function merge_opts(user_opts)
  local out = {}
  for k, v in pairs(DEFAULT_OPTS) do
    out[k] = v
  end
  if type(user_opts) == "table" then
    for k, v in pairs(user_opts) do
      out[k] = v
    end
  end
  return out
end

local function find_block_by_label_in_window(win, target_label)
  if type(win) ~= "table" then
    return nil
  end
  if type(win.layers) == "table" then
    for _, layer in ipairs(win.layers) do
      if type(layer.blocks) == "table" then
        for _, blk in ipairs(layer.blocks) do
          if blk.label == target_label and blk.block_id then
            return blk.block_id
          end
        end
      end
    end
  end
  if type(win.blocks) == "table" then
    for _, blk in ipairs(win.blocks) do
      if blk.label == target_label and blk.block_id then
        return blk.block_id
      end
    end
  end
  return nil
end

local function get_active_window(ctx)
  local ok, view = pcall(rex.session.view, {})
  if not ok or type(view) ~= "table" or type(view.windows) ~= "table" then
    return nil, nil
  end
  local target_win_id = (type(ctx) == "table" and ctx.window_id) or view.active_window_id
  if target_win_id then
    for _, win in ipairs(view.windows) do
      if win.window_id == target_win_id then
        return win, view
      end
    end
  end
  return view.windows[1], view
end

local function find_existing_block(ctx, target_label, active_window_only)
  local active_win, view = get_active_window(ctx)
  local sid = (type(view) == "table" and view.session_id) or (type(ctx) == "table" and ctx.session_id) or nil
  if active_win then
    local found = find_block_by_label_in_window(active_win, target_label)
    if found then
      return found, sid, active_win.window_id, true
    end
  end
  if active_window_only or not view or type(view.windows) ~= "table" then
    return nil, sid, nil, false
  end
  for _, win in ipairs(view.windows) do
    local found = find_block_by_label_in_window(win, target_label)
    if found then
      return found, sid, win.window_id, false
    end
  end
  return nil, sid, nil, false
end

local function find_root_tiled_anchor(ctx)
  local win = get_active_window(ctx)
  if type(win) ~= "table" or type(win.layers) ~= "table" then
    return nil
  end
  for _, layer in ipairs(win.layers) do
    if layer.kind == "tiled" and type(layer.layout) == "table" then
      if type(layer.layout.split) == "table" and type(layer.layout.split.split_id) == "string" then
        return layer.layout.split.split_id
      end
      if type(layer.layout.block_id) == "string" then
        return layer.layout.block_id
      end
    end
  end
  return nil
end

local function close_block(block_id, session_id)
  if not block_id then
    return false
  end
  local args = { block_id = block_id }
  if type(session_id) == "string" and session_id ~= "" then
    args.session_id = session_id
  end
  local ok, res = pcall(rex.call, "block.close", args)
  return ok and res ~= nil
end

local function focus_block(block_id, session_id, window_id)
  if not block_id then
    return false
  end
  local args = { block_id = block_id }
  if type(session_id) == "string" and session_id ~= "" then
    args.session_id = session_id
  end
  local ok, res = pcall(rex.call, "session.focus_block", args)
  if ok and res ~= nil then
    return true
  end
  if window_id then
    local wargs = { window_id = window_id }
    if type(session_id) == "string" and session_id ~= "" then
      wargs.session_id = session_id
    end
    local wok, wres = pcall(rex.call, "session.focus_window", wargs)
    return wok and wres ~= nil
  end
  return false
end

local function resolve_session_id(ctx)
  if type(ctx) == "table" and type(ctx.session_id) == "string" and ctx.session_id ~= "" then
    return ctx.session_id
  end
  local ok, view = pcall(rex.session.view, {})
  if ok and type(view) == "table" and type(view.session_id) == "string" and view.session_id ~= "" then
    return view.session_id
  end
  return nil
end

local function build_command(opts, ctx, subcommand, extra_args)
  local cmd = { opts.bin, subcommand }

  if opts.theme == "light" or opts.theme == "dark" then
    table.insert(cmd, "--theme")
    table.insert(cmd, opts.theme)
  end

  if opts.auto_delete == "off" or opts.auto_delete == "on_done" or opts.auto_delete == "on_exit" then
    table.insert(cmd, "--auto-delete")
    table.insert(cmd, opts.auto_delete)
  end

  if type(opts.delay) == "number" and opts.delay >= 1 then
    table.insert(cmd, "--delay")
    table.insert(cmd, tostring(math.floor(opts.delay)))
  end

  if opts.hide_idle == true then
    table.insert(cmd, "--hide-idle")
  elseif opts.hide_idle == false then
    table.insert(cmd, "--show-idle")
  end

  if subcommand == "open" and opts.close_on_jump == true then
    table.insert(cmd, "--close-on-jump")
  end

  local sid = resolve_session_id(ctx)
  if sid then
    table.insert(cmd, "--session")
    table.insert(cmd, sid)
  end

  if type(extra_args) == "table" then
    for _, a in ipairs(extra_args) do
      table.insert(cmd, a)
    end
  end

  return cmd
end

local function spawn_kanban(opts, ctx, mode_override, extra_args)
  local cmd = build_command(opts, ctx, "open", extra_args)
  local layout = rex.layout.block({
    flavor = "com.superlogical.terminal.shell",
    label = BOARD_LABEL,
    options = {
      command = cmd,
      shell = "none",
    },
  })

  local open_mode = mode_override or opts.mode
  if open_mode == "tab" then
    rex.session.new_window({
      label = "Kanban",
      layout = layout,
      focus = true,
    })
  elseif open_mode == "split" then
    local before_ratio = opts.side == "after" and (1 - opts.ratio) or opts.ratio
    if before_ratio <= 0.05 or before_ratio >= 0.95 then
      before_ratio = 0.5
    end
    rex.session.new_split({
      direction = opts.direction,
      side = opts.side,
      ratio = before_ratio,
      layout = layout,
      focus = true,
    })
  else
    rex.session.new_layer({
      bounds = opts.bounds,
      layout = layout,
      focus = true,
    })
  end
end

local function spawn_sidebar(opts, ctx, side_override)
  local side = side_override or opts.sidebar_side or "before"
  local sidebar_ratio = opts.sidebar_ratio or 0.16
  if sidebar_ratio <= 0.08 or sidebar_ratio >= 0.4 then
    sidebar_ratio = 0.16
  end

  local extra_args = {
    "--sidebar-side",
    side,
    "--sidebar-ratio",
    tostring(sidebar_ratio),
  }
  if opts.sticky_sidebar == true then
    table.insert(extra_args, "--sticky")
  else
    table.insert(extra_args, "--no-sticky")
  end

  local cmd = build_command(opts, ctx, "sidebar", extra_args)
  local layout = rex.layout.block({
    flavor = "com.superlogical.terminal.shell",
    label = SIDEBAR_LABEL,
    options = {
      command = cmd,
      shell = "none",
    },
  })

  local before_ratio = side == "after" and (1 - sidebar_ratio) or sidebar_ratio

  local split_args = {
    direction = "horizontal",
    side = side,
    ratio = before_ratio,
    layout = layout,
    focus = true,
  }

  local root_anchor = find_root_tiled_anchor(ctx)
  if root_anchor then
    split_args.anchor_id = root_anchor
  end

  rex.session.new_split(split_args)
end

local function toggle_kanban(opts, ctx, mode_override, extra_args)
  local existing_id, sid = find_existing_block(ctx, BOARD_LABEL, false)
  if existing_id then
    close_block(existing_id, sid)
    return
  end
  spawn_kanban(opts, ctx, mode_override, extra_args)
end

local function toggle_sidebar(opts, ctx, side_override)
  local existing_id, sid, existing_win_id, in_active = find_existing_block(ctx, SIDEBAR_LABEL, false)
  if existing_id then
    if in_active or opts.sticky_sidebar == true then
      close_block(existing_id, sid)
      return
    end
    -- Parked in another tab (e.g. Manager tab): jump back to it without disturbing layouts
    focus_block(existing_id, sid, existing_win_id)
    return
  end
  spawn_sidebar(opts, ctx, side_override)
end

function M.setup(user_opts)
  local opts = merge_opts(user_opts)

  rex.action({
    name = "kanban",
    title = "Toggle rex-kanban Tab Board",
    description = "Open or close the Kanban board of tabs in the current Rex session",
    run = function(ctx)
      toggle_kanban(opts, ctx, nil, nil)
    end,
  })

  rex.action({
    name = "kanban_float",
    title = "Toggle rex-kanban (floating)",
    description = "Open or close rex-kanban in a floating overlay",
    run = function(ctx)
      toggle_kanban(opts, ctx, "float", nil)
    end,
  })

  rex.action({
    name = "kanban_split",
    title = "Toggle rex-kanban (split pane)",
    description = "Open or close rex-kanban in a split pane",
    run = function(ctx)
      toggle_kanban(opts, ctx, "split", nil)
    end,
  })

  rex.action({
    name = "kanban_tab",
    title = "Open rex-kanban in dedicated tab",
    description = "Open rex-kanban in a new tab in the current session",
    run = function(ctx)
      toggle_kanban(opts, ctx, "tab", nil)
    end,
  })

  rex.action({
    name = "kanban_sidebar",
    title = "Toggle rex-kanban Tab Sidebar",
    description = "Open or close the full-height narrow tab status sidebar for the current Rex session",
    run = function(ctx)
      toggle_sidebar(opts, ctx, nil)
    end,
  })

  rex.action({
    name = "kanban_sidebar_right",
    title = "Toggle rex-kanban Tab Sidebar (right)",
    description = "Open or close the full-height narrow tab status sidebar on the right edge",
    run = function(ctx)
      toggle_sidebar(opts, ctx, "after")
    end,
  })

  if opts.key and opts.key ~= "" then
    rex.bind(opts.key, "kanban")
  end
  if opts.split_key and opts.split_key ~= "" then
    rex.bind(opts.split_key, "kanban_split")
  end
  if opts.sidebar_key and opts.sidebar_key ~= "" then
    rex.bind(opts.sidebar_key, "kanban_sidebar")
  end

  return M
end

return M
