return {
  {
    "nvim-treesitter/nvim-treesitter",
    build = ":TSUpdate",
    config = function()
      -- Register Alloy grammar (not in nvim-treesitter's built-in list)
      vim.api.nvim_create_autocmd("User", {
        pattern = "TSUpdate",
        callback = function()
          require("nvim-treesitter.parsers").alloy = {
            install_info = {
              url = "https://github.com/vincentlu/tree-sitter-alloy",
              revision = "7bcc865b0d12ff4f20876efd072fd1bc11faff48",
            },
            filetype = "alloy",
          }
        end,
      })

      -- Install parsers
      require("nvim-treesitter").install({
        "rust",
        "typescript",
        "javascript",
        "svelte",
        "html",
        "css",
        "python",
        "lua",
        "bash",
        "json",
        "yaml",
        "toml",
        "alloy",
      })

      -- Enable treesitter highlighting for all buffers
      vim.api.nvim_create_autocmd("FileType", {
        callback = function(args)
          pcall(vim.treesitter.start, args.buf)
        end,
      })
    end,
  },
}
