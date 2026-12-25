--[[
wide.lua: tables and formulas wider than the page scroll by themselves on web
pages (ARCHITECTURE.md §9.7). Runs last, for HTML only.

Without it a wide table makes the whole page scroll sideways, text included,
on phones above all. Each gets an element around it with the class dw-scroll,
which layouts/default/html/style.css lets scroll. A table can't do that itself:
`overflow` needs another display type, and with that screen readers may no
longer announce a table.
]]

if FORMAT ~= "html" and FORMAT ~= "html5" then return {} end

-- Shorter formulas inside a line fit on a phone, and stay plain text to the line around them.
local LONG = 40

return { {
  Table = function(tbl) return pandoc.Div({ tbl }, pandoc.Attr("", { "dw-scroll" })) end,
  Math = function(math)
    if math.mathtype == "DisplayMath" then
      return pandoc.Span({ math }, pandoc.Attr("", { "dw-scroll", "dw-formula" }))
    elseif #math.text > LONG then
      return pandoc.Span({ math }, pandoc.Attr("", { "dw-scroll", "dw-inline" }))
    end
  end,
} }
