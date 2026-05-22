import { Controller, Get, Post, Body, Query, Delete, Param, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ContactsService } from './contacts.service';
import { CreateContactDto } from './dto/create-contact.dto';

@ApiTags('Contacts Management')
@Controller('api/v1/contacts')
export class ContactsController {
  constructor(private readonly contactsService: ContactsService) {}

  @Get()
  @ApiOperation({ summary: 'List contacts with pagination and search' })
  async getContacts(
    @Query('page') page: string,
    @Query('limit') limit: string,
    @Query('search') search: string,
  ) {
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 50;
    return this.contactsService.getContacts(pageNum, limitNum, search);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new contact' })
  async createContact(@Body() dto: CreateContactDto) {
    return this.contactsService.createContact(dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a contact' })
  async deleteContact(@Param('id') id: string) {
    return this.contactsService.deleteContact(id);
  }
}
