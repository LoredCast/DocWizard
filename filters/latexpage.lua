--[[
latexpage.lua: numbers and references of a LaTeX document on a web page
(ARCHITECTURE.md §9.5).

pandoc reads the text of a LaTeX document but numbers nothing. This filter counts
as LaTeX does (sections, figures, tables, equations, theorems, listings), puts the
numbers where LaTeX prints them and fills in \ref, \eqref, \cref and the like. It
also puts in the drawings LaTeX made (one page of a PDF each), turns PDF figures
into SVG, and resolves the colours the document defines.

What it can't see in pandoc's tree comes from server/dokwizard/render/latex_page.py
in the metadata field dw-latex.
]]

local G = require "dwgraphics"
local L = require "dwlocale"
local stringify = pandoc.utils.stringify

local PICTURES = "_dokwizard_pictures.pdf"

local info = { within = {}, colors = {}, labels = {}, bibitems = {}, theorems = {} }
local names = {
  figure = { "Figure", "Figures" }, table = { "Table", "Tables" }, equation = { "Equation", "Equations" },
  section = { "Section", "Sections" }, chapter = { "Chapter", "Chapters" },
}
local conj = "and"
local targets = {} -- label -> { n = "2.1", kind = "section", title = Inlines }

local function read_meta(meta)
  G.read_meta(meta)
  local given = meta["dw-latex"] or {}
  local function flag(name) return given[name] == true or (given[name] and stringify(given[name]) == "true") or false end
  info.chapters, info.parts = flag("chapters"), flag("parts")
  for _, key in ipairs({ "within", "colors", "labels", "bibitems", "theorems" }) do
    for k, v in pairs(given[key] or {}) do info[key][k] = stringify(v) end
  end
  for key, n in pairs(info.bibitems) do info.bibitems[key] = tonumber(n) end
  local terms = meta["dw-terms"]
  if terms then
    local function term(key, fallback) return terms[key] and stringify(terms[key]) or fallback end
    for kind, pair in pairs(names) do
      if kind ~= "chapter" then
        names[kind] = { term(kind, pair[1]), term(kind .. "s", pair[2]) }
      end
    end
    names.chapter = { term("chapter", "Chapter"), term("chapter", "Chapters") }
    conj = term("and", "and")
  end
  for label, n in pairs(info.labels) do targets[label] = { n = n, kind = "Algorithm" } end
  local loc = L.resolve(meta["dw-lang"] and stringify(meta["dw-lang"]) or "en-US")
  info.references = meta["reference-section-title"] and stringify(meta["reference-section-title"])
    or L.term(loc, "references") or "References"
  meta["reference-section-title"] = nil
  meta["dw-latex"] = nil
  return meta
end

-- Counting ---------------------------------------------------------------------------
local section, counters, appendix = {}, {}, false

local function section_number(depth)
  local parts = {}
  for d = 1, depth do
    local n = section[d] or 0
    parts[d] = d == 1 and appendix and string.char(64 + math.max(1, math.min(26, n))) or tostring(n)
  end
  return table.concat(parts, ".")
end

-- The number of the next *kind*: "3", or "2.3" when it starts again with every chapter or section.
local function depth_of(kind)
  local within = info.theorems[kind] or info.within[kind] or (info.chapters and "chapter")
  return within == "chapter" and 1 or within == "section" and (info.chapters and 2 or 1)
    or within == "subsection" and (info.chapters and 3 or 2) or nil, within
end

local function count(kind)
  counters[kind] = (counters[kind] or 0) + 1
  local depth, within = depth_of(kind)
  if not depth or (within == "chapter" and (section[1] or 0) == 0) then return tostring(counters[kind]) end
  return section_number(depth) .. "." .. counters[kind]
end

local function restart(depth)
  for kind in pairs(counters) do
    local at = depth_of(kind)
    if at and depth <= at then counters[kind] = 0 end
  end
end

local function number_span(class, text)
  return pandoc.Span({ pandoc.Str(text) }, pandoc.Attr("", { class }))
end

local function header(h)
  local depth = h.level - (info.parts and 1 or 0)
  local title = h.content:clone()
  if depth < 1 or depth > 3 or h.classes:includes("unnumbered") then
    if h.identifier ~= "" then targets[h.identifier] = { n = stringify(title), kind = "", title = title } end
    return nil
  end
  section[depth] = (section[depth] or 0) + 1
  for d = depth + 1, 9 do section[d] = nil end
  restart(depth)
  local n = section_number(depth)
  if h.identifier ~= "" then
    targets[h.identifier] = { n = n, kind = depth == 1 and info.chapters and "chapter" or "section", title = title }
  end
  h.content:insert(1, number_span("header-section-number", n))
  h.content:insert(2, pandoc.Space())
  return h
end

local function caption_with(caption, name, n)
  local long = caption.long
  if #long == 0 then long:insert(pandoc.Plain({})) end
  local first = long[1]
  if first.content then
    local new = pandoc.Inlines({ pandoc.Str(name), pandoc.Str("\u{a0}" .. n .. ":"), pandoc.Space() })
    new:extend(first.content)
    first.content = new
  end
  caption.long = long
  return caption
end

local function figure(fig)
  if #fig.caption.long == 0 then return nil end
  local n = count("figure")
  if fig.identifier ~= "" then targets[fig.identifier] = { n = n, kind = "figure", title = fig.caption.long } end
  -- Figures inside it are (a), (b), ….
  local part = 0
  fig.content = fig.content:walk({ Figure = function(sub)
    part = part + 1
    local letter = string.char(96 + math.min(26, part))
    if sub.identifier ~= "" then targets[sub.identifier] = { n = n .. letter, kind = "figure" } end
    if #sub.caption.long == 0 then sub.caption.long:insert(pandoc.Plain({})) end
    local first = sub.caption.long[1]
    if first.content then
      first.content:insert(1, pandoc.Str("(" .. letter .. ")"))
      first.content:insert(2, pandoc.Space())
    end
    sub.classes:insert("dw-subfigure")
    return sub
  end })
  if part > 0 then fig.classes:insert("dw-subfigures") end
  fig.caption = caption_with(fig.caption, names.figure[1], n)
  return fig, false
end

local function captioned(tbl, id)
  if #tbl.caption.long == 0 then return tbl end
  local n = count("table")
  if id ~= "" then targets[id] = { n = n, kind = "table", title = tbl.caption.long } end
  tbl.caption = caption_with(tbl.caption, names.table[1], n)
  return tbl
end

local function without_marks(tex)
  return (tex:gsub("\\label%s*{[^{}]*}", ""):gsub("\\nonumber%f[%A]", ""):gsub("\\notag%f[%A]", "")
    :gsub("\\tag%*?%s*%b{}", ""))
end

-- The rows of an align or gather: split at \\ outside of inner environments and braces.
local function rows_of(body)
  local rows, depth, start, i = {}, 0, 1, 1
  while i <= #body do
    local two = body:sub(i, i + 1)
    if body:match("^\\begin%s*{", i) or body:sub(i, i) == "{" then depth = depth + 1 end
    if body:match("^\\end%s*{", i) or body:sub(i, i) == "}" then depth = depth - 1 end
    if body:match("^\\begin%s*{", i) or body:match("^\\end%s*{", i) then
      i = (body:find("}", i, true) or i) + 1
    elseif two == "\\\\" and depth == 0 then
      rows[#rows + 1] = body:sub(start, i - 1)
      i = i + 2
      start = i
    elseif body:sub(i, i) == "\\" then
      i = i + 2
    else
      i = i + 1
    end
  end
  local last = body:sub(start)
  if last:match("%S") then rows[#rows + 1] = last end
  return rows
end

-- A displayed formula with the numbers LaTeX gives its rows at the right.
local function formula(el)
  if el.mathtype ~= "DisplayMath" then return nil end
  local env, body = el.text:match("^%s*\\begin%s*{(%a+%*?)}(.*)\\end%s*{%a+%*?}%s*$")
  local numbered = env and not env:find("*", 1, true)
    and (env == "equation" or env == "align" or env == "gather" or env == "multline" or env == "flalign"
         or env == "alignat" or env == "eqnarray")
  local tag = el.text:match("\\tag%*?%s*(%b{})")
  if not numbered and not tag then
    el.text = without_marks(el.text)
    return el, false
  end
  local rows = numbered and (env == "equation" or env == "multline") and { body } or rows_of(body or el.text)
  local marks = pandoc.Inlines({})
  local any = false
  for _, row in ipairs(rows) do
    local own = row:match("\\tag%*?%s*(%b{})")
    local n
    if own then n = own:sub(2, -2):gsub("%$", "")
    elseif numbered and not row:match("\\nonumber%f[%A]") and not row:match("\\notag%f[%A]") then n = count("equation") end
    local first
    for label in row:gmatch("\\label%s*{([^{}]*)}") do
      first = first or label
      targets[label] = { n = n or "", kind = "equation" }
    end
    if n then any = true end
    marks:insert(pandoc.Span(n and { pandoc.Str("(" .. n .. ")") } or {}, pandoc.Attr(first or "", {})))
  end
  el.text = without_marks(el.text)
  if not any then return el, false end
  return pandoc.Span({ el, pandoc.Span(marks, pandoc.Attr("", { "dw-eqno" })) }, pandoc.Attr("", { "dw-equation" })), false
end

-- \label in a list item refers to the item's number.
local STYLES = {
  function(n) return tostring(n) end,
  function(n) return "(" .. string.char(96 + math.min(26, n)) .. ")" end,
  function(n) return pandoc.utils.to_roman_numeral(n):lower() end,
}
local function list_labels(list, depth)
  for i, item in ipairs(list.content) do
    local n = (STYLES[depth] or STYLES[1])((list.start or 1) + i - 1)
    for _, block in ipairs(item) do
      if block.t == "OrderedList" then
        list_labels(block, depth + 1)
      elseif block.t ~= "BulletList" then
        pandoc.Blocks({ block }):walk({ Span = function(span)
          local label = span.attributes.label
          if label and not targets[label] then targets[label] = { n = n, kind = "" } end
        end })
      end
    end
  end
end

-- "Theorem 1.1": pandoc writes the name, but counts by chapter only.
local function theorem(div)
  local env = div.classes[1]
  local first = div.content[1]
  local strong = first and first.content and first.content[1]
  if not (env and info.theorems[env] and strong and strong.t == "Strong") then return end
  local name, n = stringify(strong):match("^(.-)%s*([%w%.]*%d)%s*$")
  if not n then return end
  local shared = info.theorems[env]:match("^=(.*)$")
  n = count(shared or env)
  strong.content = pandoc.Inlines(name .. "\u{a0}" .. n)
  if div.identifier ~= "" then targets[div.identifier] = { n = n, kind = name } end
  return div
end

local function listing(code)
  local caption = code.attributes.caption
  if not caption or caption == "" then return nil end
  local n = count("listing")
  if code.identifier ~= "" then targets[code.identifier] = { n = n, kind = "Listing" } end
  code.attributes.caption, code.attributes.label = nil, nil
  local text = pandoc.Inlines({ pandoc.Str("Listing\u{a0}" .. n .. ":"), pandoc.Space() })
  local read = pandoc.read(caption, "latex").blocks[1]
  text:extend(read and read.content or { pandoc.Str(caption) })
  local id = code.identifier
  code.identifier = ""
  return pandoc.Figure({ code }, { long = { pandoc.Plain(text) } }, pandoc.Attr(id, { "dw-listing" })), false
end

local function references_heading()
  return pandoc.Header(1, info.references, pandoc.Attr("references", { "unnumbered" }))
end

local numbering = {
  traverse = "topdown",
  Header = header,
  Figure = figure,
  Math = formula,
  CodeBlock = listing,
  OrderedList = function(list) list_labels(list, 1) end,
  Table = function(tbl) return captioned(tbl, tbl.identifier), false end,
  Div = function(div)
    if div.classes:includes("dwappendix") then
      appendix = true
      section, counters = {}, {}
      return pandoc.Blocks({})
    elseif div.classes:includes("dwbibliography") then
      return pandoc.Blocks({ references_heading(), pandoc.Div({}, pandoc.Attr("refs")) }), false
    elseif div.classes:includes("dwbibitems") then
      for i, item in ipairs(div.content) do
        if item.t == "Div" then
          for key, n in pairs(info.bibitems) do
            if n == i then item.identifier = "ref-" .. key end
          end
          item.classes = { "csl-entry" }
          local first = item.content[1]
          if first and first.content then
            first.content:insert(1, pandoc.Str("[" .. i .. "]"))
            first.content:insert(2, pandoc.Space())
          end
        end
      end
      div.classes = { "references" }
      return pandoc.Blocks({ references_heading(), div }), false
    elseif #div.content == 1 and div.content[1].t == "Table" and #div.classes == 0 then
      local id = div.identifier
      div.content[1] = captioned(div.content[1], id)
      return div, false
    end
    return theorem(div)
  end,
}

-- References ---------------------------------------------------------------------------
local function one(label, with_name, eq)
  local to = targets[label]
  if not to then return { text = "??", kind = "" } end
  local n = (eq or (with_name and to.kind == "equation")) and "(" .. to.n .. ")" or to.n
  return { text = n, kind = to.kind }
end

local function reference(link)
  local text = stringify(link)
  local label = link.target:match("^#(.*)$")
  if text == "dwnameref" and label then
    local to = targets[label]
    link.content = to and to.title and pandoc.Inlines(pandoc.utils.type(to.title) == "Inlines" and to.title
      or stringify(to.title)) or pandoc.Inlines(to and to.n or "??")
    return link
  elseif text == "dwpageref" and label then
    -- A web page has no pages: a link to the place.
    link.content = pandoc.Inlines({ pandoc.Str("¶") })
    return link
  end
  local kind = link.attributes["reference-type"]
  if not kind then return nil end
  local labels = {}
  for l in (link.attributes.reference or ""):gmatch("[^,]+") do labels[#labels + 1] = (l:gsub("^%s+", ""):gsub("%s+$", "")) end
  local with_name = kind:lower():find("label", 1, true) ~= nil
  local out = pandoc.Inlines({})
  local found = {}
  for i, l in ipairs(labels) do found[i] = one(l, with_name, kind == "eqref") end
  for i, f in ipairs(found) do
    if i > 1 then
      if i == #found then out:extend({ pandoc.Space(), pandoc.Str(conj), pandoc.Space() })
      else out:extend({ pandoc.Str(","), pandoc.Space() }) end
    end
    local content = pandoc.Inlines({})
    if with_name and f.kind ~= "" and (i == 1 or found[i - 1].kind ~= f.kind) then
      local several = found[i + 1] and found[i + 1].kind == f.kind
      local name = names[f.kind]
      content:insert(pandoc.Str((name and name[several and 2 or 1] or f.kind) .. "\u{a0}"))
    end
    content:insert(pandoc.Str(f.text))
    out:insert(pandoc.Link(content, "#" .. labels[i]))
  end
  return out
end

-- \cite with a hand-written thebibliography: [1], [2, p. 4].
local function cite(el)
  local parts = pandoc.Inlines({ pandoc.Str("[") })
  for i, c in ipairs(el.citations) do
    local n = info.bibitems[c.id]
    if not n then return nil end
    if i > 1 then parts:extend({ pandoc.Str(","), pandoc.Space() }) end
    parts:insert(pandoc.Link({ pandoc.Str(tostring(n)) }, "#ref-" .. c.id))
    if #c.suffix > 0 then
      parts:extend({ pandoc.Str(","), pandoc.Space() })
      parts:extend(c.suffix)
    end
  end
  parts:insert(pandoc.Str("]"))
  return parts
end

local function colour(span)
  local style = span.attributes.style
  if not style then return nil end
  local property, value = style:match("^([%w-]*color): (.-);?$")
  if not property then return nil end
  local hex = info.colors[value] or value:match("^%x%x%x%x%x%x$")
  if hex then
    span.attributes.style = property .. ": #" .. hex
  elseif value:find("[^%a]") then
    span.attributes.style = nil
  end
  return span
end

-- Pictures ------------------------------------------------------------------------------
local function read_file(path)
  local f = io.open(path, "rb")
  if not f then return nil end
  local data = f:read("a")
  f:close()
  return data
end

local kept = {}
local function pdf_page(path, page)
  local data = kept[path] or read_file(path)
  if not data then return nil end
  kept[path] = data
  local source = string.format('#set page(width: auto, height: auto, margin: 0pt, fill: none)\n#image("picture.pdf", page: %d)\n', page)
  return G.typst(source, "svg", { ["picture.pdf"] = data })
end

local function note(what)
  return pandoc.Span({ pandoc.Str(what) }, pandoc.Attr("", { "dw-missing" }))
end

local function image(img)
  local n = tonumber(img.src:match("^dw%-picture%-(%d+)$"))
  local svg
  if n then
    svg = pdf_page(PICTURES, n)
    if not svg then return note("[Drawing: see the PDF]") end
  elseif img.src:lower():match("%.pdf$") and not img.src:find("..", 1, true) and img.src:sub(1, 1) ~= "/" then
    svg = pdf_page(img.src, 1)
    if not svg then return note("[" .. img.src .. "]") end
  elseif img.src:lower():match("%.e?ps$") then
    return note("[" .. img.src .. "]")
  end
  if svg then
    img.src = G.data_url(svg)
    img.classes:insert("dw-graphic")
  end
  -- pandoc's stand-in text for a picture without a description says nothing.
  if stringify(img.caption) == "image" then img.caption = {} end
  return img
end

return {
  { Meta = read_meta },
  numbering,
  { Link = reference, Cite = cite, Span = colour, Image = image },
}
