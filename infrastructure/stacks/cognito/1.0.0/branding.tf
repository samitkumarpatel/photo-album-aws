# Makes the hosted sign-in pages look like the app's own sign-in screen. Colors mirror the tokens at the top of
# frontend/src/mobile-first.css. Anything not set here keeps Cognito's default.
locals {
  sign_in_colors = {
    lightMode = { bg = "f6f4efff", surface = "ffffffff", raised = "eeebe4ff", text = "1f1d1aff", muted = "6d6961ff", border = "e3dfd6ff", accent = "3a57d6ff", hover = "2d47bdff", on_accent = "ffffffff" }
    darkMode  = { bg = "121211ff", surface = "1c1b1aff", raised = "262523ff", text = "f3f1ecff", muted = "a7a299ff", border = "2f2d2aff", accent = "8fa3ffff", hover = "a9b8ffff", on_accent = "0e1430ff" }
  }

  sign_in_style = {
    categories = {
      global = { colorSchemeMode = "DYNAMIC", spacingDensity = "REGULAR", pageHeader = { enabled = false }, pageFooter = { enabled = false } }
      form   = { location = { horizontal = "CENTER", vertical = "CENTER" }, displayGraphics = true }
    }
    components = {
      pageBackground = merge({ image = { enabled = false } }, { for mode, c in local.sign_in_colors : mode => { color = c.bg } })
      pageText       = { for mode, c in local.sign_in_colors : mode => { headingColor = c.text, bodyColor = c.muted, descriptionColor = c.muted } }
      form = merge(
        { borderRadius = 26, backgroundImage = { enabled = false }, logo = { enabled = true, location = "CENTER", position = "TOP", formInclusion = "IN" } },
        { for mode, c in local.sign_in_colors : mode => { backgroundColor = c.surface, borderColor = c.border } },
      )
      primaryButton = { for mode, c in local.sign_in_colors : mode => {
        defaults = { backgroundColor = c.accent, textColor = c.on_accent }
        hover    = { backgroundColor = c.hover, textColor = c.on_accent }
        active   = { backgroundColor = c.hover, textColor = c.on_accent }
      } }
      secondaryButton = { for mode, c in local.sign_in_colors : mode => {
        defaults = { backgroundColor = c.surface, borderColor = c.border, textColor = c.text }
        hover    = { backgroundColor = c.raised, borderColor = c.border, textColor = c.text }
        active   = { backgroundColor = c.raised, borderColor = c.border, textColor = c.text }
      } }
    }
    componentClasses = {
      buttons    = { borderRadius = 24 }
      focusState = { for mode, c in local.sign_in_colors : mode => { borderColor = c.accent } }
      input = merge({ borderRadius = 14 }, { for mode, c in local.sign_in_colors : mode => {
        defaults = { backgroundColor = c.surface, borderColor = c.muted }, placeholderColor = c.muted
      } })
      inputLabel       = { for mode, c in local.sign_in_colors : mode => { textColor = c.text } }
      inputDescription = { for mode, c in local.sign_in_colors : mode => { textColor = c.muted } }
      link = { for mode, c in local.sign_in_colors : mode => {
        defaults = { textColor = c.accent }, hover = { textColor = c.hover }
      } }
    }
  }
}

# Managed login shows nothing for a client until it has a style.
resource "aws_cognito_managed_login_branding" "client" {
  for_each = merge({ web = aws_cognito_user_pool_client.web.id }, { for domain, client in aws_cognito_user_pool_client.passkeys : "passkeys" => client.id })

  user_pool_id = aws_cognito_user_pool.this.id
  client_id    = each.value
  settings     = jsonencode(local.sign_in_style)

  dynamic "asset" {
    for_each = {
      logo_light    = { category = "FORM_LOGO", mode = "LIGHT", file = "logo-light.svg" }
      logo_dark     = { category = "FORM_LOGO", mode = "DARK", file = "logo-dark.svg" }
      favicon_light = { category = "FAVICON_SVG", mode = "LIGHT", file = "favicon.svg" }
      favicon_dark  = { category = "FAVICON_SVG", mode = "DARK", file = "favicon.svg" }
    }
    content {
      category   = asset.value.category
      color_mode = asset.value.mode
      extension  = "SVG"
      bytes      = filebase64("${path.module}/assets/${asset.value.file}")
    }
  }
}

moved {
  from = aws_cognito_managed_login_branding.web
  to   = aws_cognito_managed_login_branding.client["web"]
}
